# Como o registro funciona

No Claude Code, o launcher adiciona hooks ao arquivo `.claude/settings.local.json` do projeto. A cada edição (Edit, Write, MultiEdit, NotebookEdit), o hook guarda o conteúdo anterior e o posterior.

No Codex, inicie a extensão antes de ativar o registro, aprove em `/hooks` os hooks de `.codex/hooks.json` e mantenha a captura por comando ligada.

- **Somente observação:** o hook não aprova nem bloqueia ferramentas.
- **Requisito:** o comando `node` precisa estar no `PATH`.
- **Privacidade:** arquivos como `.env` e chaves privadas não são copiados. Revise as exclusões em **Configurações › Launcher for Claude Code & Codex**.
- **Armazenamento local:** tudo fica no seu disco; nada é enviado a serviços externos.

Alterações feitas por comandos de terminal, ferramentas MCP e geradores também entram na revisão, identificadas como **Mudou por comando**. O hook registra o estado do projeto no envio do pedido e o compara ao fim da resposta. Para desativar, use a configuração `claudeCodeLauncher.captureCommandChanges`.
