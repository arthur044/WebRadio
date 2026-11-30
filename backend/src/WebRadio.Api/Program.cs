using System.Buffers.Text;
using System.Text.Json.Serialization;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Scalar.AspNetCore;
using Serilog;
using Serilog.Formatting.Compact;
using WebRadio.Api.Features.Auth;
using WebRadio.Api.Features.Health;
using WebRadio.Api.Features.Realtime;
using WebRadio.Api.Infra;
using WebRadio.Application.Abstracoes;
using WebRadio.Infrastructure.Seguranca;
using Microsoft.AspNetCore.RateLimiting;
using WebRadio.Api.Segredos;
using WebRadio.Application;
using WebRadio.Infrastructure.DependencyInjection;

var builder = WebApplication.CreateBuilder(args);

// Segredos por arquivo (Docker secrets, 05 §5.3): /run/secrets/Jwt__SigningKey vira Jwt:SigningKey.
// Entra depois das variáveis de ambiente, então o arquivo vence — mesmo código em dev e prod.
builder.Configuration.AddKeyPerFile("/run/secrets", optional: true);

// Serilog JSON; request logging registra o path SEM a query string (S-M09: access_token na query do hub).
// ReadFrom.Services: sinks extras registrados no DI (os testes capturam os logs da requisição por ele).
builder.Host.UseSerilog((ctx, services, cfg) => cfg
    .ReadFrom.Services(services)
    .MinimumLevel.Information()
    .MinimumLevel.Override("Microsoft.AspNetCore", Serilog.Events.LogEventLevel.Warning)
    // Cada comando SQL sairia como Information (texto do SQL a cada request e a cada tick do outbox).
    .MinimumLevel.Override("Microsoft.EntityFrameworkCore", Serilog.Events.LogEventLevel.Warning)
    .Destructure.With<MascaraSegredosPolicy>()
    .Enrich.FromLogContext()
    .WriteTo.Console(new CompactJsonFormatter()));

// Fail-fast de segredos (S-C02): o host RECUSA subir com segredo vazio, __GERAR__ ou curto.
builder.Services.AddOptions<JwtOptions>().BindConfiguration(JwtOptions.Secao).ValidateOnStart();
builder.Services.AddOptions<SegurancaOptions>().BindConfiguration(SegurancaOptions.Secao).ValidateOnStart();
builder.Services.AddOptions<PlayoutOptions>().BindConfiguration(PlayoutOptions.Secao).ValidateOnStart();
builder.Services.AddOptions<RedisOptions>().BindConfiguration(RedisOptions.Secao).ValidateOnStart();
builder.Services.AddOptions<SeedOptions>().BindConfiguration(SeedOptions.Secao).ValidateOnStart();
builder.Services.AddOptions<StorageOptions>().BindConfiguration(StorageOptions.Secao).ValidateOnStart();
// Harbor__AtrasDoProxy: true só no docker-compose.live.yml, junto do harbor-borda (E2-F11).
builder.Services.AddOptions<WebRadio.Application.Features.Harbor.HarborOptions>().BindConfiguration(WebRadio.Application.Features.Harbor.HarborOptions.Secao).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<WebRadio.Application.Features.Harbor.HarborOptions>, WebRadio.Application.Features.Harbor.HarborOptionsValidator>();
// Pedidos__LimitePorIp, Pedidos__TetoPendentes, Pedidos__ExpiracaoMinutos (07, E3-F01): faixa inválida recusa o boot.
builder.Services.AddOptions<WebRadio.Application.Features.Pedidos.PedidosOptions>().BindConfiguration(WebRadio.Application.Features.Pedidos.PedidosOptions.Secao).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<WebRadio.Application.Features.Pedidos.PedidosOptions>, WebRadio.Application.Features.Pedidos.PedidosOptionsValidator>();
builder.Services.AddOptions<WebRadio.Application.Features.Playout.RotacaoOptions>().BindConfiguration(WebRadio.Application.Features.Playout.RotacaoOptions.Secao).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<WebRadio.Application.Features.Playout.RotacaoOptions>, WebRadio.Application.Features.Playout.RotacaoOptionsValidator>();
builder.Services.AddOptions<WebRadio.Application.Features.Midias.MidiaOptions>().BindConfiguration(WebRadio.Application.Features.Midias.MidiaOptions.Secao).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<WebRadio.Application.Features.Midias.MidiaOptions>, WebRadio.Application.Features.Midias.MidiaOptionsValidator>();
builder.Services.AddSingleton<IValidateOptions<StorageOptions>, StorageOptionsValidator>();
builder.Services.AddSingleton<IValidateOptions<RedisOptions>, RedisOptionsValidator>();
builder.Services.AddSingleton<IValidateOptions<SeedOptions>, SeedOptionsValidator>();
builder.Services.AddSingleton<IValidateOptions<JwtOptions>, JwtOptionsValidator>();
builder.Services.AddSingleton<IValidateOptions<SegurancaOptions>, SegurancaOptionsValidator>();
builder.Services.AddSingleton<IValidateOptions<PlayoutOptions>, PlayoutOptionsValidator>();

builder.Services.AddApplication();
builder.Services.AddInfrastructure(builder.Configuration);
if (builder.Environment.IsDevelopment()) builder.Services.AddDevDataSeeder();
builder.Services.AddScannerNoOpSePermitido(builder.Configuration, builder.Environment);

builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.AddProblemDetails();
builder.Services.AddExceptionHandler<TratadorDeExcecoes>();
builder.Services.AddEndpointModules();
builder.Services.AddTaxa401DoLogin(); // #9: AUTH_401_TAXA por minuto
HealthEndpoints.AddHealthChecksDaApi(builder.Services, builder.Configuration);
RealtimeEndpoints.AddRealtime(builder.Services, builder.Configuration);
builder.Services.AddOpenApi();

// Produção exige configuração explícita de rede e hosts (sem isso o stack subiria "aberto" ou quebrado):
//  - Rede:SubnetApp ausente faria todo cliente dividir o IP do nginx (um balde de 100/min só = auto-DoS);
//  - AllowedHosts precisa listar o host público (o nginx repassa Host = PUBLIC_AUTHORITY), `api` e 127.0.0.1.
var subnet = builder.Configuration["Rede:SubnetApp"];
// Prefixo < 8 (ex.: 0.0.0.0/0) confiaria em qualquer X-Forwarded-For e burlaria o limiter por IP.
var subnetValida = System.Net.IPNetwork.TryParse(subnet ?? "", out var rede) && rede.PrefixLength >= 8;
if (!builder.Environment.IsDevelopment())
{
    if (!subnetValida)
        throw new InvalidOperationException("Rede:SubnetApp (CIDR da rede `app`, prefixo ≥ 8) é obrigatória fora de Development.");
    // Sem Redis o bloqueio de login ficaria por réplica (N réplicas = N vezes mais tentativas): exigido fora de Development.
    if (string.IsNullOrWhiteSpace(builder.Configuration["Redis:Host"]))
        throw new InvalidOperationException("Redis:Host é obrigatório fora de Development (bloqueio de login compartilhado, D21).");
    // A senha do banco vem do arquivo de segredo (Banco__Senha); sem ele o stack subiria e só o login no SQL falharia.
    if (builder.Configuration["Banco:Senha"] is null)
        throw new InvalidOperationException("Banco:Senha é obrigatória fora de Development (arquivo de segredo Banco__Senha).");
    // Sem storage não há upload nem mídia: a seção inteira é exigida (a credencial é validada pelo StorageOptionsValidator).
    if (string.IsNullOrWhiteSpace(builder.Configuration["Storage:Endpoint"]))
        throw new InvalidOperationException("Storage:Endpoint é obrigatório fora de Development (MinIO interno, ex.: minio:9000).");
    var hosts = builder.Configuration["AllowedHosts"];
    if (string.IsNullOrWhiteSpace(hosts) || hosts.Contains('*'))
        throw new InvalidOperationException("AllowedHosts precisa listar os hosts permitidos (sem '*') fora de Development.");
    // O HostFiltering compara só o NOME (ignora a porta do cabeçalho): uma entrada "host:porta" nunca casa e toda requisição
    // viraria 400. Lista-se "localhost", não "localhost:8080".
    if (hosts.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Any(h => !h.StartsWith('[') && h.Contains(':')))
        throw new InvalidOperationException("AllowedHosts não pode ter porta (use só o nome do host: o filtro ignora a porta e uma entrada com porta nunca casa).");
}

// S-A11: só o proxy da rede `app` pode dizer o IP do cliente; um salto só (nginx). Sem a subnet configurada,
// nenhum proxy é confiável e o X-Forwarded-For é ignorado (falha fechada).
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
    o.ForwardLimit = 1;
    o.KnownProxies.Clear();
    o.KnownIPNetworks.Clear();
    if (subnetValida)
        o.KnownIPNetworks.Add(System.Net.IPNetwork.Parse(subnet!));
    // Mesma lista do AllowedHosts (#19): um X-Forwarded-Host fora dela é ignorado em vez de virar o Host da requisição.
    // Vazio (ou com '*', só aceito em Development) = sem restrição, como o próprio AllowedHosts.
    var permitidos = builder.Configuration["AllowedHosts"];
    if (!string.IsNullOrWhiteSpace(permitidos) && !permitidos.Contains('*'))
        foreach (var host in permitidos.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            o.AllowedHosts.Add(host);
});
builder.Services.AddSingleton<WebRadio.Api.Infra.OrigensPermitidas>();

// JWT (parâmetros do 05 §6). Emissão, refresh e políticas entram na F07; aqui só a validação que a
// FallbackPolicy exige para devolver 401 em vez de estourar sem esquema de autenticação.
builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer();
builder.Services.AddOptions<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme)
    .Configure<IOptions<JwtOptions>>((o, jwt) =>
    {
        o.MapInboundClaims = false;
        o.Events = new JwtBearerEvents
        {
            OnTokenValidated = VersaoDeSegurancaDoToken.ValidarAsync,
            // O WebSocket do navegador não manda cabeçalho Authorization: no hub (e só nele) o token vem na query, que
            // nunca vai para o log (S-M09).
            OnMessageReceived = ctx =>
            {
                if (ctx.HttpContext.Request.Path.StartsWithSegments(RadioHub.Rota)
                    && ctx.Request.Query.TryGetValue("access_token", out var token) && !string.IsNullOrEmpty(token))
                    ctx.Token = token;
                return Task.CompletedTask;
            },
        };
        o.TokenValidationParameters = new TokenValidationParameters
        {
            ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
            ValidateIssuer = true,
            ValidIssuer = EmissorDeTokens.Issuer,
            ValidateAudience = true,
            ValidAudience = EmissorDeTokens.Audience,
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            RequireExpirationTime = true,
            RequireSignedTokens = true,
            // P10: sem folga. Quem emite e quem valida são o mesmo processo (um relógio só), e o hub fecha a conexão no `exp` puro (CloseOnAuthenticationExpiration):
            // com 30 s de tolerância o token vencido ainda reconectava e a conexão nascia vencida, num laço de ~1 conexão por segundo até a tolerância acabar.
            ClockSkew = TimeSpan.Zero,
            RoleClaimType = "role",
            NameClaimType = "name",
            IssuerSigningKeys = ChavesDeValidacao(jwt.Value).ToList(),
        };
    });
builder.Services.AddAuthorizationBuilder()
    .AddPolicy("PodeModerar", p => p.RequireAuthenticatedUser().RequireRole("Locutor", "Admin"))
    .AddPolicy("SomenteAdmin", p => p.RequireAuthenticatedUser().RequireRole("Admin"))
    .SetFallbackPolicy(new Microsoft.AspNetCore.Authorization.AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());

// Limite global de 600/min por IP (00-arquitetura.md §174). O IP só serve de chave de partição; nunca é logado.
// Por que 600 e não 100: ouvintes atrás de NAT (CGNAT de operadora, escola, empresa) dividem UM IP; com 100/min por IP a audiência inteira de uma
// rede passava a tomar 429. É um teto por IP; o abuso fino é do login (por conta e IP), do semáforo de PBKDF2 e do pedido (domínio).
// RateLimit:LimiteGlobalPorMinuto (env RateLimit__LimiteGlobalPorMinuto) existe para o Compose de smoke/E2E (#146): o browser e o
// smoke saem todos do mesmo IP. Acima de 600 só vale em Development; fora dele a API recusa subir.
const int LimiteGlobalPadrao = 600;
var limiteGlobalTexto = builder.Configuration["RateLimit:LimiteGlobalPorMinuto"];
var limiteGlobal = LimiteGlobalPadrao;
if (!string.IsNullOrWhiteSpace(limiteGlobalTexto)
    && (!int.TryParse(limiteGlobalTexto, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out limiteGlobal)
        || limiteGlobal is < 1 or > 100_000))
    throw new InvalidOperationException("RateLimit:LimiteGlobalPorMinuto precisa ser um inteiro entre 1 e 100000.");
if (limiteGlobal > LimiteGlobalPadrao && !builder.Environment.IsDevelopment())
    throw new InvalidOperationException($"RateLimit:LimiteGlobalPorMinuto acima de {LimiteGlobalPadrao} só é aceito em Development (o limite global é defesa de produção).");
// O listener interno :8081 é isento: healthcheck e polling do Liquidsoap vêm de poucos IPs fixos.
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    // Login e registro: limite ESTRITO por IP, num balde separado do global (a chave é a mesma IpChave). Login: 30/min (era 5; ouvintes atrás de NAT dividem o IP,
    // e o bloqueio por conta e IP e o semáforo de PBKDF2 é que seguram a força bruta).
    o.AddPolicy(AuthEndpoints.PoliticaLogin, ctx => RateLimitPartition.GetFixedWindowLimiter(IpChave.De(ctx.Connection.RemoteIpAddress),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy(AuthEndpoints.PoliticaRegistrar, ctx => RateLimitPartition.GetFixedWindowLimiter(IpChave.De(ctx.Connection.RemoteIpAddress),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 3, Window = TimeSpan.FromHours(1) }));
    o.AddPolicy(AuthEndpoints.PoliticaTrocarSenha, ctx => RateLimitPartition.GetFixedWindowLimiter(IpChave.De(ctx.Connection.RemoteIpAddress),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy(AuthEndpoints.PoliticaSessao, ctx => RateLimitPartition.GetFixedWindowLimiter(IpChave.De(ctx.Connection.RemoteIpAddress),
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(1) }));
    o.OnRejected = async (ctx, ct) =>
    {
        var http = ctx.HttpContext;
        if (http.GetEndpoint()?.Metadata.GetMetadata<EnableRateLimitingAttribute>()?.PolicyName == AuthEndpoints.PoliticaLogin)
        {
            // Excedeu o limite de login: MESMO 401, mesmo corpo e mesmos headers (sem Retry-After) que credencial
            // errada. Um 429 distinto serviria de oráculo (D21 / S-A12). SEM hash aqui: esta rota roda em TODA requisição
            // rejeitada, e PBKDF2 nela viraria amplificador de DoS (1 IP a 100 req/s saturaria a CPU). Ser limitado
            // depende só do IP, então não há oráculo de timing por conta.
            http.Response.StatusCode = StatusCodes.Status401Unauthorized;
            await http.Response.WriteAsJsonAsync(TratadorDeExcecoes.Credenciais(), options: null, contentType: "application/problem+json", ct);
            return;
        }

        // Retry-After real: o que o limiter informa (a janela de registrar é de 1 h, a global de 1 min).
        var segundos = ctx.Lease.TryGetMetadata(MetadataName.RetryAfter, out var espera) ? (int)Math.Ceiling(espera.TotalSeconds) : 60;
        http.Response.Headers.RetryAfter = Math.Max(1, segundos).ToString(System.Globalization.CultureInfo.InvariantCulture);
    };
    o.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(ctx =>
        ctx.Connection.LocalPort == ListenerInterno.PortaInterna
            ? RateLimitPartition.GetNoLimiter("interno")
            : RateLimitPartition.GetFixedWindowLimiter(IpChave.De(ctx.Connection.RemoteIpAddress),
                _ => new FixedWindowRateLimiterOptions { PermitLimit = limiteGlobal, Window = TimeSpan.FromMinutes(1) }));
});

static IEnumerable<SecurityKey> ChavesDeValidacao(JwtOptions jwt)
{
    // Cada chave com o kid derivado dela mesma; a anterior (se houver) só valida, durante a rotação (05 §5.1).
    foreach (var texto in new[] { jwt.SigningKey, jwt.SigningKeyAnterior })
    {
        if (string.IsNullOrWhiteSpace(texto)) continue;
        var bytes = Base64Url.DecodeFromChars(texto);
        yield return new SymmetricSecurityKey(bytes) { KeyId = EmissorDeTokens.KidDe(bytes) };
    }
}

var app = builder.Build();

if (!subnetValida)
    app.Logger.LogWarning("Rede:SubnetApp ausente: X-Forwarded-For será ignorado (aceitável só em Development).");

app.UseForwardedHeaders();
app.UseContagemDe401DoLogin();
// Request logging ANTES do exception handler: erros de domínio (409/400) viram resposta tratada e saem como
// Information; só exceção inesperada é logada como Error (uma vez, pelo TratadorDeExcecoes).
app.UseSerilogRequestLogging();
app.UseExceptionHandler();
app.UseStatusCodePages();
app.UseLimiteDeCorpoDeAuth();
app.UseRouting();
app.UseMarcaDoEndpointDeLogin(); // #9: marca o login para o AUTH_401_TAXA (o exception handler zera o endpoint)
app.UseListenerInternoGuard();
app.UseRateLimiter();
app.UseAuthentication();
app.UseTokenInvalidoNoHubRecusado();
app.UseTrocaDeSenhaObrigatoria();
app.UseAuthorization();

app.MapEndpointModules();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
    app.MapScalarApiReference().AllowAnonymous();
}

// Seeders (Admin inicial; locutores de dev). Idempotentes e sob applock; sem configuração não tocam no banco.
await using (var escopo = app.Services.CreateAsyncScope())
    foreach (var inicializador in escopo.ServiceProvider.GetServices<IInicializadorDeDados>())
        await inicializador.ExecutarAsync(app.Lifetime.ApplicationStopping);

app.Run();

// Ponto de entrada exposto para WebApplicationFactory<Program> nos testes de integracao.
public partial class Program;
