-- Acesso vitalício à compra: o link de download deixa de ter prazo.
--
-- Até aqui o token nascia com `expires_at = agora + 72h`. Os handlers passam a
-- gravar NULL (sem prazo); esta migration tira o prazo dos links já emitidos e
-- ainda não usados, para quem comprou antes não ficar com link vencido.
--
-- Token USADO fica como está: o estorno marca `used = true` e vence o token
-- (handlers/webhook.js), e esse bloqueio precisa continuar valendo.
update public.download_tokens
   set expires_at = null
 where used = false
   and expires_at is not null;
