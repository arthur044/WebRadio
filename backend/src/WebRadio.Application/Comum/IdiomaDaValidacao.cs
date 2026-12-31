using System.Globalization;
using System.Reflection;
using FluentValidation;
using FluentValidation.Resources;

namespace WebRadio.Application.Comum;

/// <summary>
/// Toda mensagem de campo sai em pt-BR (P13), com o nome do campo como o usuário o lê (P14). Sem isto o FluentValidation segue a
/// cultura do processo (o contêiner não define nenhuma: inglês) e monta o nome quebrando o da propriedade ("Titulo Musica").
/// <para>
/// As traduções substituídas não flexionam gênero ("Preencha o campo Senha"): a mesma frase serve para qualquer campo. As demais
/// vêm do pacote em pt-BR. A chave do erro no ProblemDetails continua sendo o nome da propriedade: só o texto muda.
/// </para>
/// <para>
/// Os nomes ficam num lugar só (e não num <c>WithName</c> por regra) para um campo repetido em vários validadores não divergir.
/// Propriedade nova com acento ou preposição no nome entra aqui.
/// </para>
/// </summary>
public static class IdiomaDaValidacao
{
    private const string Idioma = "pt-BR";

    private static readonly Dictionary<string, string> Nomes = new(StringComparer.Ordinal)
    {
        ["Ativo"] = "Ativo",
        ["Artista"] = "Artista",
        ["Busca"] = "Busca",
        ["Descricao"] = "Descrição",
        ["Email"] = "E-mail",
        ["FimExibicaoUtc"] = "Fim da exibição",
        ["FimUtc"] = "Fim",
        ["ImagemChave"] = "Imagem",
        ["InicioExibicaoUtc"] = "Início da exibição",
        ["InicioUtc"] = "Início",
        ["LinkDestino"] = "Link de destino",
        ["LocutorId"] = "Locutor",
        ["Mensagem"] = "Mensagem",
        ["Motivo"] = "Motivo",
        ["Nome"] = "Nome",
        ["NomeOriginal"] = "Nome do arquivo",
        ["NomeOuvinte"] = "Nome do ouvinte",
        ["NovaSenha"] = "Nova senha",
        ["Pagina"] = "Página",
        ["Prioridade"] = "Prioridade",
        ["Role"] = "Papel",
        ["Senha"] = "Senha",
        ["SenhaAtual"] = "Senha atual",
        ["SenhaInicial"] = "Senha inicial",
        ["Status"] = "Status",
        ["Tamanho"] = "Tamanho da página",
        ["Tipo"] = "Tipo",
        ["TipoMidia"] = "Tipo de mídia",
        ["Titulo"] = "Título",
        ["TituloMusica"] = "Título da música",
    };

    /// <summary>Idempotente. Mexe nas opções GLOBAIS do FluentValidation, que valem para o processo inteiro.</summary>
    public static void Configurar()
    {
        var idiomas = new LanguageManager { Culture = new CultureInfo(Idioma) };
        idiomas.AddTranslation(Idioma, "NotEmptyValidator", "Preencha o campo {PropertyName}.");
        idiomas.AddTranslation(Idioma, "NotNullValidator", "Preencha o campo {PropertyName}.");
        idiomas.AddTranslation(Idioma, "MaximumLengthValidator", "O campo {PropertyName} aceita no máximo {MaxLength} caracteres.");
        idiomas.AddTranslation(Idioma, "EmailValidator", "Informe um e-mail válido.");
        idiomas.AddTranslation(Idioma, "EnumValidator", "Valor inválido no campo {PropertyName}.");
        ValidatorOptions.Global.LanguageManager = idiomas;
        ValidatorOptions.Global.DisplayNameResolver = (_, membro, _) => Nome(membro);
    }

    /// <summary>Nulo deixa o FluentValidation montar o nome (regra sobre o objeto inteiro, ou propriedade fora da lista).</summary>
    private static string? Nome(MemberInfo? membro) => membro is not null && Nomes.TryGetValue(membro.Name, out var nome) ? nome : null;
}
