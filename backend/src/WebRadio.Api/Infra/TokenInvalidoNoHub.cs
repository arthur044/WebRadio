using WebRadio.Api.Features.Realtime;

namespace WebRadio.Api.Infra;

/// <summary>
/// P10. O hub aceita ouvinte anônimo (02 §10), então um token vencido ou revogado entraria CALADO como anônimo: o locutor reconectaria sem o grupo
/// <c>locutores</c> e, como a conexão anônima não vence, ficaria assim sem saber. Quem MANDA um token no hub (Bearer na negociação, <c>access_token</c> na query do
/// WebSocket) precisa que ele valha; sem token nenhum segue anônimo. O cliente trata o 401 renovando o token e tentando de novo.
/// <para>Vai depois do <c>UseAuthentication</c>, que é quem decide se o token vale.</para>
/// </summary>
public static class TokenInvalidoNoHub
{
    public static IApplicationBuilder UseTokenInvalidoNoHubRecusado(this IApplicationBuilder app)
        => app.Use(async (ctx, next) =>
        {
            if (ctx.Request.Path.StartsWithSegments(RadioHub.Rota)
                && ctx.User.Identity?.IsAuthenticated != true
                && (ctx.Request.Headers.Authorization.Count > 0 || !string.IsNullOrEmpty(ctx.Request.Query["access_token"])))
            {
                ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
                return;
            }

            await next();
        });
}
