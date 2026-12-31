using System.Buffers.Text;
using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using WebRadio.Infrastructure.Persistencia;
using WebRadio.Infrastructure.Persistencia.Eventos;
using Microsoft.Extensions.DependencyInjection;

namespace WebRadio.Api.IntegrationTests;

/// <summary>Host da API para testes: segredos válidos em memória, sem SQL (a conexão nunca é aberta).</summary>
public sealed class ApiFactory : WebApplicationFactory<Program>
{
    public static readonly string ChaveValida = Base64Url.EncodeToString(Enumerable.Range(0, 48).Select(i => (byte)(i * 7)).ToArray());

    private readonly string _nomeDoBanco = Guid.NewGuid().ToString();

    public Dictionary<string, string?> Config { get; } = new()
    {
        ["Jwt:SigningKey"] = ChaveValida,
        ["Seguranca:Pepper"] = ChaveValida,
        ["Playout:Token"] = new string('a', 64),
        ["ConnectionStrings:RadioDb"] = "Server=nao-existe;Database=x;User Id=x;Password=x;TrustServerCertificate=True",
        ["Rede:SubnetApp"] = "172.28.0.0/24",
        ["AllowedHosts"] = "localhost;api",
        // O laço do outbox fica desligado: cada teste que precisa dele roda o passe à mão (ou religa).
        ["Outbox:Dispatcher"] = "false",
    };

    /// <summary>IP do socket simulado e porta local (TestServer não tem socket de verdade).</summary>
    public IPAddress? RemoteIp { get; set; }
    public int LocalPort { get; set; } = 8080;
    public string Ambiente { get; set; } = "Development";

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment(Ambiente);
        // #102: sem reload, o host não cria um FileSystemWatcher (uma instância de inotify, limite de 128 no runner) por appsettings.
        builder.UseSetting("hostBuilder:reloadConfigOnChange", "false");
        // UseSetting (e não AddInMemoryCollection): o Program lê builder.Configuration no topo, antes
        // de ConfigureAppConfiguration ser aplicado.
        foreach (var (chave, valor) in Config) builder.UseSetting(chave, valor);
        builder.ConfigureTestServices(services =>
        {
            services.AddTransient<Microsoft.AspNetCore.Hosting.IStartupFilter>(_ => new SocketSimulado(this));

            // Banco em memória no lugar do SQL Server (sem Docker): o resto da composição é a real.
            foreach (var d in services.Where(d => d.ServiceType == typeof(DbContextOptions<RadioDbContext>)
                                                  || d.ServiceType.Name.StartsWith("IDbContextOptionsConfiguration", StringComparison.Ordinal)).ToList())
                services.Remove(d);
            services.AddDbContext<RadioDbContext>((escopo, o) => o.UseInMemoryDatabase(_nomeDoBanco).ComEventosDeDominio(escopo));
            // O SQL do playout (UPDLOCK, READPAST, coluna calculada) só existe no SQL Server: aqui a fila está sempre vazia (204); o SQL real tem teste próprio na Infrastructure.
            services.AddScoped<WebRadio.Application.Abstracoes.IFilaDoPlayout, FilaDoPlayoutVazia>();
            services.AddScoped<WebRadio.Application.Features.Relatorios.IRelatorioDeReproducoes, RelatorioFalso>();

            // O SenhaHasher da composição (registrado por fábrica) troca de custo: o mesmo semáforo e o mesmo fluxo, com 1.000
            // iterações em vez de 210 mil. Cada login e cada usuário criado pagava ~100 ms de PBKDF2, metade do tempo desta
            // suíte; o custo real tem teste próprio (SenhaHasherTests). Um hasher que o teste injeta (instância) não é tocado.
            var hasher = services.LastOrDefault(d => d.ServiceType == typeof(WebRadio.Application.Abstracoes.ISenhaHasher));
            if (hasher?.ImplementationFactory is not null)
            {
                services.Remove(hasher);
                services.AddSingleton<WebRadio.Application.Abstracoes.ISenhaHasher>(sp => HasherDeTeste(
                    int.TryParse(sp.GetRequiredService<Microsoft.Extensions.Configuration.IConfiguration>()["Seguranca:HashMaxConcorrencia"], out var max) && max >= 1
                        ? max
                        : Math.Max(1, Environment.ProcessorCount)));
            }
        });
    }

    /// <summary>O SenhaHasher real com custo de teste (1.000 iterações).</summary>
    public static WebRadio.Infrastructure.Seguranca.SenhaHasher HasherDeTeste(int limiteConcorrencia = 0)
        => new(limiteConcorrencia >= 1 ? limiteConcorrencia : Math.Max(1, Environment.ProcessorCount), TimeSpan.FromSeconds(5), 1_000);

    private sealed class SocketSimulado(ApiFactory f) : Microsoft.AspNetCore.Hosting.IStartupFilter
    {
        public Action<Microsoft.AspNetCore.Builder.IApplicationBuilder> Configure(Action<Microsoft.AspNetCore.Builder.IApplicationBuilder> next)
            => app =>
            {
                app.Use((ctx, n) =>
                {
                    ctx.Connection.RemoteIpAddress = f.RemoteIp;
                    ctx.Connection.LocalPort = ctx.Request.Headers.TryGetValue("X-Test-LocalPort", out var p) ? int.Parse(p!) : f.LocalPort;
                    return n(ctx);
                });
                next(app);
            };
    }
}

public static class ApiFactoryExtensions
{
    public const string Senha = "uma-senha-bem-longa-123";

    /// <summary>Cria um usuário direto no banco (o hash vem do hasher real da aplicação).</summary>
    public static Guid CriarUsuario(this ApiFactory f, string email, WebRadio.Domain.Enums.Role role, bool deveTrocar = false, bool ativo = true, Guid? id = null)
    {
        using var escopo = f.Services.CreateScope();
        var db = escopo.ServiceProvider.GetRequiredService<WebRadio.Application.Abstracoes.IRadioDbContext>();
        var hasher = escopo.ServiceProvider.GetRequiredService<WebRadio.Application.Abstracoes.ISenhaHasher>();
        var agora = DateTime.UtcNow;
        var u = new WebRadio.Domain.Usuarios.Usuario(id ?? Guid.NewGuid(), "Fulano", email, hasher.Hash(Senha), role, deveTrocar, agora);
        if (!ativo) u.Desativar(false, agora);
        db.Usuarios.Add(u);
        db.SaveChangesAsync().GetAwaiter().GetResult();
        return u.Id;
    }
}

internal sealed class FilaDoPlayoutVazia : WebRadio.Application.Abstracoes.IFilaDoPlayout
{
    public Task<WebRadio.Application.Abstracoes.PedidoParaTocar?> CapturarPedidoAsync(Guid instancia, DateTime agora, CancellationToken ct) => Task.FromResult<WebRadio.Application.Abstracoes.PedidoParaTocar?>(null);

    public Task<IReadOnlyList<WebRadio.Application.Abstracoes.CandidataDaRotacao>> CandidatasForaDaJanelaAsync(WebRadio.Domain.Enums.TipoMidia tipo, int sorteio, DateTime corteDaJanela, Guid emVoo, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<WebRadio.Application.Abstracoes.CandidataDaRotacao>>([]);

    public Task<WebRadio.Application.Abstracoes.CandidataDaRotacao?> MaisAntigaDaJanelaAsync(WebRadio.Domain.Enums.TipoMidia tipo, DateTime corteDaJanela, Guid emVoo, CancellationToken ct) =>
        Task.FromResult<WebRadio.Application.Abstracoes.CandidataDaRotacao?>(null);
}

internal sealed class RelatorioFalso : WebRadio.Application.Features.Relatorios.IRelatorioDeReproducoes
{
    public Task<IReadOnlyList<WebRadio.Application.Features.Relatorios.MidiaMaisTocadaDto>> MaisTocadasAsync(DateTime deUtc, DateTime ateUtc, int top, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<WebRadio.Application.Features.Relatorios.MidiaMaisTocadaDto>>(
            [new(Guid.Parse("11111111-1111-1111-1111-111111111111"), "Aurora", "Banda", WebRadio.Domain.Enums.TipoMidia.Musica, top)]);
}
