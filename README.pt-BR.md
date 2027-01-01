# Agent Lobby

Antes chamada Launcher for Claude Code & Codex.

[Read in English](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/README.md)

Claude Code, Codex e modelos locais do Ollama em um só chat, no VS Code e no Cursor: troque de agente sem recomeçar, retome conversas, use os dois em equipe numa tarefa (experimental), revise as mudanças arquivo por arquivo e gerencie skills, plugins, regras, agentes, servidores MCP, permissões e hooks.

Extensão independente: não é feita nem mantida pela Anthropic nem pela OpenAI. "Claude" e "Claude Code" são marcas da Anthropic; "Codex" é marca da OpenAI.

![Claude Code e Codex no mesmo chat](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/chat.pt-br.png)

## O que ela faz

- **Abra o chat** pelo ícone no título do editor ou pela barra de status. Em **Configurações → Geral → Chat padrão**, escolha `codex`, `claude` ou `auto`. Em `auto`, o Agent Lobby usa o Claude Code quando disponível e o Codex quando só ele está instalado. Na aba **Conversas**, retome conversas do projeto ou comece uma nova em qualquer um dos dois.
- **Veja os limites das assinaturas** do Claude e do Codex, na tela inicial e no botão **Limites** da barra de status: quanto de cada janela já foi usado e quando ela volta.
- **Converse na barra lateral do Agent Lobby.** A view **Chat do Agent Lobby**, na barra lateral secundária, ao lado do Claude Code e do Codex, reúne os agentes na mesma caixa de mensagem: escolha Claude Code, Codex ou Local, o modelo, a intensidade e o modo de permissão, use os comandos com `/` e anexe arquivos e imagens. Cada conversa fica numa aba, em que você troca de agente sem recomeçar, e as mensagens enviadas durante uma resposta esperam numa fila. Ela usa o programa e o login das extensões oficiais.
- **Revisa mudanças da IA.** As edições registradas do Claude Code e do Codex aparecem em **Mudanças**, agrupadas pelo seu pedido e acompanhadas do diff. Para o Claude Code, o painel também mostra a explicação registrada antes da edição, quando disponível. Aceite ou recuse o arquivo inteiro, um trecho ou o pedido inteiro, no painel ou direto no editor, e desfaça uma recusa.
- **Modelos locais no chat.** Escolha **Local** no seletor de modelos. Rode o [Ollama](https://ollama.com/download) em `127.0.0.1:11434`, clique em **Adicionar modelo** e informe um modelo com suporte a ferramentas, como `qwen2.5:1.5b`. Use **Atualizar modelos locais** para listar também os modelos baixados pelo terminal. O Agent Lobby usa o executável do Codex da extensão oficial ou do PATH. Inicie o Ollama com `OLLAMA_CONTEXT_LENGTH=64000`: a [janela padrão de 4 mil tokens](https://docs.ollama.com/context-length) na maioria das placas de vídeo é insuficiente para o pedido e as ferramentas do Codex. O Local tem sessão e modos de permissão próprios. Você pode passar uma tarefa ao Codex na mesma aba. O próximo pedido envia o contexto da conversa ao agente na nuvem.
- **Captura o que os comandos mudaram.** Formatadores, `npm install`, geradores de código e ferramentas MCP mudam arquivos sem passar pelas ferramentas de edição do Claude. Ao fim de cada resposta, o Agent Lobby compara o projeto com o estado do momento em que você enviou o pedido e lista essas mudanças como **Mudou por comando**, prontas para revisar e recusar. Com o Codex na máquina, o registro instala a mesma captura para ele, e os arquivos que o Codex muda aparecem do mesmo jeito depois que você aprova os hooks no `/hooks` do Codex.
- **Copia um resumo para o PR.** Um clique põe na área de transferência um resumo em markdown das mudanças, agrupado por pedido.
- **Gerencia skills, plugins, regras, agentes, servidores MCP, permissões e hooks** em abas próprias, inclusive em workspaces com várias pastas. As abas Skills, Regras e MCP também mostram as skills, os `AGENTS.md` e os servidores MCP do Codex.
- O chat recupera pedidos interrompidos e a fila em pausa. Cada aba pode ter sua pasta e seu título. Use @ para adicionar contexto e Ctrl+F ou Cmd+F para buscar na conversa.
- Ao lado do seletor de modelo, o chat mostra os agentes e tarefas em segundo plano, que você acompanha e para um a um, e um anel com quanto do contexto está em uso. Clique no anel para ver o uso por categoria (só no Claude Code) e o botão **Compactar**.
- Use **Anexar arquivos** para incluir arquivos na mensagem. Para compartilhar uma conversa, abra **Compartilhar contexto** e escolha **Exportar contexto** ou **Importar contexto**. Revise os arquivos exportados antes de enviá-los, pois podem conter código e dados sensíveis.
- **Orquestrador (experimental).** Em **Modelo**, escolha **Equipe · Claude → Codex → Claude** para o Claude planejar e o Codex implementar após a confirmação. Depois dos testes, o agente que não fez a maioria dos passos revisa o diff. Se faltar cota ou acesso, o agente disponível pode assumir o planejamento ou a execução. Sem revisão cruzada do commit testado, o PR automático fica retido para você conferir em **Ver diff**. A escolha vale só para a tarefa, inclusive ao retomá-la, e ativa a revisão mesmo se o projeto tiver `review: false`. A aba **Orquestrador** recebe um pedido e o entrega à CLI `orquestra`, que vem com a extensão. A CLI planeja, mostra o plano, executa cada passo no Claude Code ou no Codex com o seu próprio login de assinatura, faz um commit por passo num branch `orquestra/…`, roda o teste do projeto e, se você pedir, abre o PR. Nada é editado antes de você confirmar o plano: se o pedido é vago, o planner pergunta primeiro, e você pode pedir mudanças no plano ou tirar passos. Quando a tarefa termina ou para, uma notificação avisa e o card diz o que fazer. A extensão em si nunca roda `git` nem `gh`. [Como funciona](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md).

Cada extensão oficial cuida do seu chat, login, modelos e permissões.

| Conversas | Equipe Claude + Codex | Revisão das mudanças |
| --- | --- | --- |
| ![Conversas](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/conversations.pt-br.png) | ![Equipe Claude + Codex](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/orchestrator.pt-br.png) | ![Revisão das mudanças](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/changes-sidebar.pt-br.png) |

| Servidores MCP | Permissões |
| --- | --- |
| ![Servidores MCP](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/mcp.pt-br.png) | ![Permissões](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/permissions.pt-br.png) |

## Começando

O passo a passo (**Agent Lobby: Abrir o passo a passo**) abre na instalação e percorre estas etapas:

1. Instalar e abrir a extensão oficial do Claude Code ou do Codex.
2. Fazer login na conta do agente que você vai usar.
3. Abrir a pasta do projeto.
4. Executar **Ativar registro de mudanças**. O hook roda com `node`, então o Node.js precisa estar no `PATH`.
5. No Codex, aprovar os hooks em `/hooks`. Começar uma conversa nova e pedir uma edição.
6. Revisar a mudança em **Mudanças** ou no editor.

| Atalho | Windows e Linux | macOS |
| --- | --- | --- |
| Próximo / anterior trecho do Claude | `Alt+]` / `Alt+[` | `Ctrl+Alt+]` / `Ctrl+Alt+[` |
| Aceitar / recusar o trecho no cursor | `Alt+Shift+Y` / `Alt+Shift+N` | `Ctrl+Alt+Y` / `Ctrl+Alt+N` |

## Privacidade e dados locais

- O histórico de revisão fica no seu disco. O Chat do Agent Lobby e o Orquestrador usam o Claude Code e o Codex para enviar pedidos à Anthropic ou à OpenAI. No **Local**, os pedidos ao modelo vão para o Ollama no seu computador; o programa do Codex, os servidores MCP e os comandos que ele roda continuam seguindo a sua configuração do Codex. **Por padrão, se a cota acabar no chat, o outro provedor recebe o pedido, os anexos e o contexto da conversa.** Para impedir o envio automático, desative **Configurações → Geral → Trocar de agente ao atingir a cota** antes de enviar o pedido.
- Com o Claude Code, o registro adiciona hooks ao `.claude/settings.local.json` do projeto e guarda as cópias em `.claude/launcher-changes/`, que ganha um `.gitignore` próprio. O hook só observa: ele nunca aprova nem bloqueia uma ferramenta, e nunca executa nada do seu projeto. Com o Codex, ele grava os hooks do turno em `.codex/hooks.json`, que o git não ignora: não o envie, porque o caminho do script é da sua máquina.
- Para capturar o que os comandos mudaram, o hook anota o estado do projeto quando você envia o pedido e guarda cópias dos arquivos de texto, dentro de metade do orçamento de armazenamento e até 2.000 arquivos. `.git`, `node_modules`, `.claude` e o que os `.gitignore` do projeto listam (em qualquer pasta, com negações `!`) ficam de fora. Para desligar: `claudeCodeLauncher.captureCommandChanges`.
- Arquivos `.env`, chaves privadas, certificados e arquivos de credenciais nunca são copiados (`claudeCodeLauncher.historyExcludedPatterns`). O histórico revisado é limpo depois de 30 dias.
- Mudanças feitas fora do Claude (por você ou por outros programas) não são capturadas enquanto ele está parado. Durante uma resposta, são: o hook compara o projeto antes e depois e não sabe quem salvou um arquivo, então elas aparecem como **Mudou por comando**. Confira essas antes de recusar.

## Janelas remotas, WSL e contêineres

O Agent Lobby roda onde o workspace está, como a extensão oficial: no WSL, por SSH ou num dev container, o hook usa o `node` dessa máquina e as conversas ficam no `~/.claude` dela. Instale o Node.js 22+ lá. **Mostrar no sistema** passa a revelar no Explorer (ou copia o caminho), e onde o sistema de arquivos não tem lixeira, recusar um arquivo criado para e pede que você o apague à mão: o Agent Lobby nunca apaga em definitivo.

## Requisitos

- VS Code 1.94 ou mais novo, ou um Cursor compatível.
- A extensão oficial do Claude Code (`anthropic.claude-code`) ou do Codex (`openai.chatgpt`) para abrir o respectivo chat.
- Node.js 22 ou mais novo no `PATH` da máquina onde está o workspace, para o registro de mudanças.
- Workspace confiável. No Restricted Mode, o Agent Lobby fica desligado.
- Só para a aba Orquestrador: `git`, a CLI do Claude Code (`claude`) ou a do Codex (`codex`) com login de assinatura, e o `gh` com login para abrir PRs. A aba confere cada um antes de chamar um modelo.

## Configurações

| Configuração | Padrão | O que faz |
| --- | --- | --- |
| `claudeCodeLauncher.language` | `auto` | Idioma da interface: `auto` segue o editor (português ou inglês), ou escolha `en` ou `pt-br` |
| `claudeCodeLauncher.inlineChanges` | `true` | Mostra as marcas da revisão no editor |
| `claudeCodeLauncher.captureCommandChanges` | `true` | Captura também o que comandos de terminal, ferramentas MCP e geradores mudaram |
| `claudeCodeLauncher.historyExcludedPatterns` | arquivos sensíveis | Caminhos que nunca são copiados para o histórico |
| `claudeCodeLauncher.historyRetentionDays` | `30` | Dias de histórico revisado; `0` mantém tudo |
| `claudeCodeLauncher.historyMaxStorageMB` | `128` | Orçamento de armazenamento; ao atingi-lo, novas capturas pausam |
| `claudeCodeLauncher.manageEditorGroups` | `false` | Deixa o Agent Lobby tirar abas de arquivo do grupo do chat |
| `claudeCodeLauncher.chat.autoTransfer` | `true` | Ao atingir a cota, o Chat do Agent Lobby espera os subagentes terminarem, pergunta antes de encerrar comandos em segundo plano e envia o pedido, os anexos e o contexto recente ao outro provedor (Anthropic ou OpenAI). Se ambos atingirem a cota, aguarda a primeira renovação conhecida com a aba aberta. Use **Parar** para cancelar. Sem horário conhecido, retome pela fila. |
| `claudeCodeLauncher.defaultChat` | `auto` | Chat dos atalhos e das novas abas |
| `claudeCodeLauncher.showStatusBarItem` | `true` | Mostra o chat padrão na barra de status |
| `claudeCodeLauncher.hookExecutionMode` | `auto` | Como o hook é registrado; `disabled` desliga |
| `claudeCodeLauncher.orchestrator.cliPath` | vazio | Outra cópia da CLI `orquestra` para a aba Orquestrador. Vazio usa a que vem com a extensão. Configuração da máquina: um projeto não a altera |
| `claudeCodeLauncher.orchestrator.autoResume` | `true` | Retoma uma tarefa da aba Orquestrador pausada por cota na hora que a mensagem de limite deu, com o VS Code aberto |

## Mais detalhes

- [Referência completa](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/REFERENCIA.md): semântica da revisão, captura por comando, diagnóstico de captura, dados locais, janelas remotas, recuperação e desenvolvimento.
- [O que os testes comprovam](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/VERIFICACAO.md).
- [O orquestrador](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md) (em inglês): comandos, `.orquestra/project.json`, verificações de segurança e testes.
- [Changelog](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/CHANGELOG.pt-BR.md).

Licença MIT.
