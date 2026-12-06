# Launcher for Claude Code

[Read in English](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/README.md)

Abre o chat oficial do Claude Code no VS Code e no Cursor e mostra, arquivo por arquivo, o que o Claude mudou, para você aceitar ou recusar cada mudança.

Extensão independente: não é feita nem mantida pela Anthropic. "Claude" e "Claude Code" são marcas da Anthropic.

![Painel Mudanças em português, com o pedido, os arquivos para revisar e o diff](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/changes-panel.pt-br.png)

## O que ela faz

- **Abre o chat** na barra lateral ou em abas do editor, pelo ícone no título do editor ou pelo item **Claude** na barra de status. No Cursor, onde a barra lateral do Claude Code fica dentro do Explorer, esses atalhos mostram o chat em aba. A view do launcher lista as conversas do projeto para você retomar qualquer uma.
- **Revisa as mudanças do Claude.** Cada arquivo que o Claude edita aparece em **Mudanças**, agrupado pelo seu pedido, com o diff e o que ele disse antes de editar. Aceite ou recuse o arquivo inteiro, um trecho ou o pedido inteiro, no painel ou direto no editor, e desfaça uma recusa.
- **Captura o que os comandos mudaram.** Formatadores, `npm install`, geradores de código e ferramentas MCP mudam arquivos sem passar pelas ferramentas de edição do Claude. Ao fim de cada resposta, o launcher compara o projeto com o estado do momento em que você enviou o pedido e lista essas mudanças como **Mudou por comando**, prontas para revisar e recusar.
- **Copia um resumo para o PR.** Um clique põe na área de transferência um resumo em markdown das mudanças, agrupado por pedido.
- **Gerencia skills, regras, agentes, servidores MCP, permissões e hooks** em abas próprias, inclusive em workspaces com várias pastas.
- **Orquestrador (experimental).** A aba **Orquestrador** recebe um pedido e o entrega à CLI `orquestra`, que vem com a extensão. A CLI planeja, mostra o plano, executa cada passo no Claude Code ou no Codex com o seu próprio login de assinatura, faz um commit por passo num branch `orquestra/…`, roda o teste do projeto e, se você pedir, abre o PR. Nada é editado antes de você confirmar o plano: se o pedido é vago, o planner pergunta primeiro, e você pode pedir mudanças no plano ou tirar passos. Quando a tarefa termina ou para, uma notificação avisa e o card diz o que fazer. A extensão em si nunca roda `git` nem `gh`. [Como funciona](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md).

O chat, o login, os modelos e as permissões continuam com a extensão oficial **Claude Code** (`anthropic.claude-code`).

| Mudanças na barra lateral | Conversas | Permissões |
| --- | --- | --- |
| ![Mudanças na barra lateral](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/changes-sidebar.pt-br.png) | ![Conversas](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/conversations.pt-br.png) | ![Permissões](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/permissions.pt-br.png) |

## Começando

O passo a passo (**Launcher for Claude Code: Abrir o passo a passo**) abre na instalação e percorre estas etapas:

1. Instalar a extensão oficial do Claude Code. O launcher oferece o botão **Instalar**.
2. Abrir a pasta do projeto.
3. Executar **Ativar registro de mudanças**. O hook roda com `node`, então o Node.js precisa estar no `PATH`.
4. Começar uma conversa **nova** e pedir uma edição. O Claude carrega os hooks ao iniciar a conversa; as que já estavam abertas não registram nada.
5. Revisar a mudança em **Mudanças** ou no editor.

| Atalho | Windows e Linux | macOS |
| --- | --- | --- |
| Próximo / anterior trecho do Claude | `Alt+]` / `Alt+[` | `Ctrl+Alt+]` / `Ctrl+Alt+[` |
| Aceitar / recusar o trecho no cursor | `Alt+Shift+Y` / `Alt+Shift+N` | `Ctrl+Alt+Y` / `Ctrl+Alt+N` |

## Escolha o fluxo

- **Conversas**: abra um novo chat do Claude Code ou retome uma conversa para perguntas e edições interativas.
- **Mudanças**: confira as edições dessas conversas, compare diffs e aceite ou recuse arquivos ou trechos. Ative o registro antes de iniciar uma conversa nova.
- **Orquestrador**: descreva uma tarefa que precisa de plano, commits por passo, teste do projeto e revisão e PR opcionais. Exige um repositório git local e pelo menos uma CLI de provedor com login; não exige os dois provedores.

## Tarefas guiadas, do plano ao resultado

1. Abra **Orquestrador** e escolha a pasta do projeto em workspaces com várias pastas. Entre em **Configurações do orquestrador** (ou **Revisar configurações** no primeiro uso). Preencha **Comando de teste** e **Branch base**, depois **Salvar configurações**. Também é possível definir idioma do planejamento e provedor padrão. Salvar cria ou atualiza `.orquestra/project.json`; confira e commite essa configuração antes de planejar. Esses campos dispensam edição de JSON.
2. Volte a **Tarefas**, leia os motivos de disponibilidade de Claude, Codex e GitHub e escolha um provedor disponível. Descreva o resultado esperado e os arquivos relevantes. **Anexar arquivos** inclui especificações ou exemplos; confira o conteúdo antes de enviar. Use **Gerar plano** para começar. Isso não autoriza edições pelo modelo, mas o teste na base roda depois que um plano é produzido.
3. Se houver perguntas, use **Responder e planejar**, ou **Planejar sem responder** para aceitar as suposições do planner. Expanda o plano e confira objetivo, critério de conclusão, arquivos editáveis, referências e limites de turnos de cada passo. Use **Pedir mudanças** e **Refazer o plano**, ou a lixeira de um passo, antes da confirmação. O último passo restante não pode ser removido. Se o replanejamento falhar, o plano anterior permanece: a mudança pedida não foi aplicada.
4. Antes de **Confirmar e executar**, confira branch, teste configurado, arquivos envolvidos e **Teste na base**. Deixe **Abrir PR no final** desmarcado para executar localmente. Ao marcar, a ação vira **Confirmar e executar (com PR)**: depois do teste verde, a CLI pode enviar o branch e abrir um PR com `gh`. Confira o destino no card; pode ser o branch de partida em vez do branch base configurado. A confirmação executa e commita os passos; o plano confirmado não pode mais ser reescrito.
5. Acompanhe a etapa, as contagens de passos concluídos e pulados e a próxima ação no card. Expanda para ver detalhes ou abra o canal de saída **Orquestra**. Ao terminar, confira **Último teste**, **Revisão** e o resultado do PR separadamente: teste verde não significa aprovação atual da revisão nem PR aberto. Com revisão cruzada ligada, problemas pendentes podem segurar o PR automático mesmo com teste aprovado. Confira-os antes de **Abrir PR**; **Ver PR** abre um PR existente.

Sem arquivo do projeto, os padrões efetivos são `npm test`, branch base `main`, provedor preferido Claude, dois ciclos de reparo, limite de 900 segundos para o teste e de 1.800 segundos por chamada de modelo. O teste na base fica ligado; revisão cruzada e worktrees ficam desligadas. Sem modelo configurado, a CLI do provedor escolhe o modelo; o de revisão usa o do planejamento como fallback. O idioma do plano segue o pedido, salvo configuração. Criar PR exige escolha explícita (`origin`, sem rascunho por padrão).

Em **Avançado**, configure modelos por etapa, tempo limite por chamada, ciclos de reparo (0–2), **Revisão cruzada** e **Uma worktree por tarefa**. Salvar o formulário preserva os demais campos do projeto. Já **Criar configuração do projeto** grava e abre um modelo de JSON: liga a revisão cruzada e usa `npm test`, ou um comando que falha de propósito se um `package.json` legível não tiver script de teste. Esse modelo difere de continuar com os padrões efetivos. O `setup` da worktree, permissões de shell, opções de teste na base/tempo limite do teste e remoto/rascunho do PR continuam no JSON; o formulário não configura esses campos.

## Encontre e recupere tarefas

**Tarefas recentes** mostra até 20 tarefas não arquivadas da pasta selecionada, ordenadas da mais nova por criação, não pela última atividade. **Buscar por pedido ou objetivo** compara texto sem diferenciar maiúsculas e minúsculas; não busca IDs, arquivos, logs, arquivos de tarefas arquivadas nem tarefas antigas fora da lista carregada. Combine com **Todas**, **Em andamento**, **Aguardando ação** ou **Concluídas**; as contagens incluem todas as tarefas carregadas, independentemente da busca. Espera por cota conta como em andamento; perguntas, confirmação e recuperação aguardam ação; teste aprovado ou PR aberto conta como concluída. **Limpar filtros** limpa busca e filtro. Para tarefas antigas, use `orquestra list` e `orquestra status <id>` no terminal.

| Situação | Próxima ação |
| --- | --- |
| Provedor indisponível | Leia o motivo, instale ou faça login na CLI indicada e use **Conferir de novo**. Escolha explicitamente um provedor disponível se o preferido estiver indisponível. Essa seleção indisponível bloqueia o planejamento. |
| GitHub indisponível | Continue localmente sem PR. Só enviar/abrir PR exige `gh` com login e remoto adequado; configure e use **Abrir PR** depois. |
| Árvore com alterações locais | Commite ou guarde suas alterações com stash antes de continuar. Para execução independente, ligue **Uma worktree por tarefa** e configure `setup` se precisar instalar dependências; a própria configuração do projeto ainda precisa estar commitada. |
| Teste na base já falha | Corrija o ambiente/teste primeiro ou inclua a correção no plano antes de confirmar. Caso contrário, os reparos podem gastar cota com uma falha anterior. Se o teste gerar arquivos, ignore/limpe esses arquivos antes da confirmação. |
| Pausa por cota | O outro provedor disponível pode assumir. Se nenhum puder continuar, espere ou use **Retomar**. Com `autoResume` ligado (padrão), um horário de retorno conhecido gera uma tentativa automática com o VS Code aberto; sem horário conhecido, retome manualmente. |
| Tarefa interrompida ou parada | Reabra o card e leia o motivo. **Retomar** reconcilia os passos commitados sem repeti-los. Preserve as edições de que precisa antes de **Retomar descartando sobras**: a ação remove sobras não commitadas no branch da tarefa, com cópias de segurança limitadas, mantendo os passos commitados. |
| Teste ou passo continua falhando | Siga a ação oferecida: rodar o teste de novo, tentar mais turnos (até 40), tentar outro provedor, pular um passo elegível ou **Continuar no chat**. Esta última copia o contexto e abre uma nova conversa do Claude. **Arquivar** tira a tarefa da lista e mantém o branch. |

## Privacidade e dados locais

- As cópias de revisão e os registros de tarefas do orquestrador ficam locais, na máquina que hospeda o workspace. Armazenamento local não significa processamento local pelos modelos: pedidos, textos/imagens anexados, contexto do repositório e edições parciais podem ser enviados aos provedores Claude ou Codex selecionados pelas CLIs, inclusive ao provedor que assume após uma cota. O processamento segue as políticas do provedor e da sua conta. Confira os anexos antes de enviar; exclusões do histórico não garantem que o provedor não receba o mesmo conteúdo por outro caminho de contexto. Escolher um PR também envia o branch e o conteúdo do PR ao remoto GitHub configurado.
- O registro adiciona hooks ao `.claude/settings.local.json` do projeto e guarda as cópias em `.claude/launcher-changes/`, que ganha um `.gitignore` próprio. O hook só observa: ele nunca aprova nem bloqueia uma ferramenta, e nunca executa nada do seu projeto.
- Para capturar o que os comandos mudaram, o hook anota o estado do projeto quando você envia o pedido e guarda cópias dos arquivos de texto, dentro de metade do orçamento de armazenamento e até 2.000 arquivos. `.git`, `node_modules`, `.claude` e o que os `.gitignore` do projeto listam (em qualquer pasta, com negações `!`) ficam de fora. Para desligar: `claudeCodeLauncher.captureCommandChanges`.
- Arquivos `.env`, chaves privadas, certificados e arquivos de credenciais nunca são copiados (`claudeCodeLauncher.historyExcludedPatterns`). O histórico revisado é limpo depois de 30 dias.
- Mudanças feitas fora do Claude (por você ou por outros programas) não são capturadas.

## Janelas remotas, WSL e contêineres

O launcher roda onde o workspace está, como a extensão oficial: no WSL, por SSH ou num dev container, o hook usa o `node` dessa máquina e as conversas ficam no `~/.claude` dela. Instale o Node.js 22+ lá. **Mostrar no sistema** passa a revelar no Explorer (ou copia o caminho), e onde o sistema de arquivos não tem lixeira, recusar um arquivo criado para e pede que você o apague à mão: o launcher nunca apaga em definitivo.

## Requisitos

- VS Code 1.94 ou mais novo, ou um Cursor compatível.
- A extensão oficial Claude Code.
- Node.js 22 ou mais novo no `PATH` da máquina onde está o workspace, para o registro de mudanças.
- Workspace confiável. No Restricted Mode, o launcher fica desligado.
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
| `claudeCodeLauncher.manageEditorGroups` | `false` | Deixa o launcher tirar abas de arquivo do grupo do chat |
| `claudeCodeLauncher.showStatusBarItem` | `true` | Mostra o item **Claude** na barra de status |
| `claudeCodeLauncher.hookExecutionMode` | `auto` | Como o hook é registrado; `disabled` desliga |
| `claudeCodeLauncher.orchestrator.cliPath` | vazio | Outra cópia da CLI `orquestra` para a aba Orquestrador. Vazio usa a que vem com a extensão. Configuração da máquina: um projeto não a altera |
| `claudeCodeLauncher.orchestrator.autoResume` | `true` | Retoma uma tarefa da aba Orquestrador pausada por cota na hora que a mensagem de limite deu, com o VS Code aberto |

## Mais detalhes

- [Referência completa](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/REFERENCIA.md): semântica da revisão, captura por comando, diagnóstico de captura, dados locais, janelas remotas, recuperação e desenvolvimento.
- [O que os testes comprovam](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/VERIFICACAO.md).
- [O orquestrador](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md) (em inglês): comandos, `.orquestra/project.json`, verificações de segurança e testes.
- [Changelog](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/CHANGELOG.pt-BR.md).

Licença MIT.
