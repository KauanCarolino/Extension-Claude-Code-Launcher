# Verificação e compatibilidade

Detalhes de verificação do Agent Lobby, separados do README para mantê-lo objetivo. O comportamento completo está na [referência](REFERENCIA.md). [English version](VERIFICATION.md).

## Escopo da verificação

Os testes de `test/chat.test.js` simulam os protocolos do Claude Code e do Codex. Cobrem a troca nos dois sentidos, a ordem da fila, os anexos, o modo Plano, a espera por subagentes, a renovação da cota e o cancelamento. Para repetir após compilar, execute `node --test test/chat.test.js`. Esses testes não usam contas reais.

As jornadas de teste cobrem ativação, comandos, preservação das preferências com a gestão desligada, CRLF, UTF-8 com BOM, recusa de criação, desfazer, revisão parcial e edição humana entre capturas. BOM, Unicode e final de linha são conferidos no documento e nos bytes salvos. Alteração da presença do BOM, finais de linha mistos e UTF-8 inválido devem bloquear a reversão.

No modo VSIX, uma jornada adicional executa o hook instalado em um arquivo sintético e verifica sua ingestão e revisão no editor. Os testes de adaptadores abrangem falhas de gravação, recuperação e concorrência. Notebooks com alterações não salvas e providers virtuais recebem testes negativos reais, que comprovam a preservação dos buffers e o bloqueio de mutações; isso não habilita a revisão desses recursos, e a revisão de recursos não admitidos bloqueia alterações de conteúdo.

Esses cenários não comprovam a abertura autenticada de conversas nem o funcionamento em hosts remotos. Os relatórios identificam o editor, o sistema e o artefato de cada execução. Uma matriz configurada não equivale a um resultado aprovado.

A validação comum fixa o VS Code 1.94.0, a versão mínima declarada. Toda semana, o workflow de compatibilidade (`.github/workflows/compat.yml`) repete a instalação do VSIX, a jornada do hook e o contrato `official` no VS Code estável mais recente e na versão atual da extensão oficial, para avisar cedo quando um comando interno do Claude Code (`claude-vscode.*`) ou o formato dos hooks mudar. Uma execução aprovada vale para as versões daquela data; o resumo do job registra quais foram.

Os testes de Node também carregam as páginas das views em português e com o dicionário em inglês, e `test/l10n.test.js` reprova quando uma frase marcada no código não tem tradução ou quando o manifesto usa uma chave ausente em `package.nls.json` ou `package.nls.pt-br.json`.

O agente **Local** é coberto com um Ollama e um Codex simulados; os testes que iniciam o Codex simulado são pulados no Windows. Em 2026-12-30, no Windows, o `codex.exe` da extensão oficial 26.1218.102019 também foi executado contra um servidor Ollama falso: aceitou `modelProvider: ollama`, enviou os pedidos ao `CODEX_OSS_BASE_URL` e gravou o nome do cliente como `originator` da sessão, que é o que separa as conversas do Local. Nenhuma execução com um modelo real do Ollama foi feita, então a qualidade das respostas, o uso de ferramentas e o tamanho do contexto não estão verificados.

## Ambientes remotos

O Agent Lobby e a extensão oficial são extensões de workspace: numa janela remota, os dois rodam no host do workspace, e o hook usa o `node` e o `~/.claude` desse host. Isso decorre do manifesto (`extensionKind: ["workspace"]` no Agent Lobby; a oficial não declara `extensionKind` e, por rodar código, fica no workspace) e não foi exercitado numa janela remota real: WSL, Remote-SSH, Dev Containers e Codespaces **não têm teste automatizado**.

O que foi verificado em 22/11/2026, na 1.2.9:

- a suíte de testes Node inteira (407 testes, inclusive o hook por edição, a captura do turno executada como processo e o controlador com o editor simulado) passou num contêiner `node:22-bookworm-slim` (Debian 12, Node 22.23.5), com usuário sem privilégios, `HOME` temporário e sem lixeira no sistema;
- os testes cobrem, com o editor simulado, as duas diferenças de uma janela remota: revelar no Explorer ou copiar o caminho em vez de abrir o gerenciador de arquivos local, e a recusa de um arquivo criado que para com o motivo quando a lixeira não existe, sem apagar em definitivo.

Para conferir num ambiente remoto real, siga a lista em [REFERENCIA.md](REFERENCIA.md#janelas-remotas-wsl-e-contêineres).

## Captura por comando

`test/hook-turn.test.js` exercita o hook do turno com arquivos reais: criação, mudança e exclusão por comando com antes e depois revisáveis, um segundo `Stop` no mesmo turno, edições do Edit/Write que não se repetem, um formatador depois delas e comandos entre duas edições do mesmo arquivo, as exclusões (`.git`, `node_modules`, `.gitignore` da raiz e de subpastas com negações, privacidade, binários), as regras do `.gitignore` (âncoras, só pastas, negação, classes, `**` e escapes), captura pausada, manutenção, manifesto adulterado, orçamento das cópias, coleta das cópias antigas e a saída vazia do processo. `test/turn-capture.test.js` liga o resultado ao painel: o rótulo, o pedido e a explicação tirados do transcript e o aviso de terminal dispensado. O contrato `official` com o Claude Code real continua cobrindo só o formato dos hooks no evento Setup; uma conversa real com `UserPromptSubmit` e `Stop` não é automatizada.

## Compatibilidade de hooks

A compatibilidade de hooks é verificada separadamente. O modo automático exige que o schema da extensão oficial selecionada declare `command` com `args` separados. Não se presume uma versão mínima do Claude a partir dessa capacidade. Consulte o [contrato oficial dos hooks](https://code.claude.com/docs/en/hooks#command-hook-fields).


## Orquestrador

A CLI `orquestra` tem uma suíte própria (`npm run test:orchestrator`, 218 testes), descrita arquivo por arquivo no [README do orquestrador](../orchestrator/README.md#tests). Ela percorre o fluxo inteiro (plano, passos, commits, teste, reparos, push e PR para um repositório bare numa pasta temporária) com binários falsos de `claude`, `codex` e `gh`, e cobre os caminhos que param um job: cota em um ou nos dois modelos, arquivo bloqueado, arquivos fora do passo, commit feito pelo worker, planner que edita, teste que trava, lock abandonado e árvore suja. Cobre também a conversa sobre o plano (perguntas, novo plano, passo pulado), o dobro de turnos depois do teto, um modelo por caminho, o teste na base, o checkout trocado no meio de um passo, a cópia do que é descartado, o lock do repositório, um branch apagado, a base do PR, o reparo dentro do plano, cota só em chamada que falhou, arquivos deixados pelo teste ou pela checagem, arquivos de contexto, a passagem das edições não commitadas na troca por cota, a hora em que a cota volta, a revisão cruzada e a worktree por tarefa. O `npm test` soma o lado da aba e um teste de contrato: o `dist/orchestrator/cli.js` empacotado faz um job inteiro, inclusive uma pausa por cota reconhecida pelos textos embutidos no bundle, e o código da aba lê cada estado que ele grava. O teste do pacote confere que o VSIX leva a CLI e que ela roda sem `node_modules`. No modo `--vsix`, o teste de host roda a CLI instalada no próprio Electron do editor ao longo de um job inteiro.

O que isso não comprova:

- **Modelos de verdade.** Nenhum teste chama o Claude ou o Codex. Os adapters são testados contra binários falsos que seguem as flags e a saída do Claude Code 2.x e do `codex exec --json`; quem recusa uma CLI com flags mudadas é a checagem de início (versão e uma sondagem com uma flag falsa).
- **Mensagens de cota reais.** Os textos de cota vêm do binário do Claude Code 2.1.331 e do código-fonte do Codex, não de uma execução capturada (`orchestrator/fixtures/quota/README.md`).
- **Windows.** Localmente, o Windows é simulado: `process.platform` vira `win32`, e o `cmd.exe` e o `taskkill` são trocados por scripts que gravam os argumentos recebidos. Isso confere a linha de comando exata, não como o `cmd.exe` de verdade a lê. Os de verdade só rodam no CI do Windows.
- **A pergunta interativa** (`[y/N]`) é testada num terminal de verdade só no Linux, pelo `script`.
- **O stream de um CLI de verdade.** As linhas de andamento e o teto de turnos vêm dos eventos `stream-json` do `claude` falso e do JSONL do `codex` falso, no formato dos reais. Um CLI de verdade que renomeie um evento perderia as linhas de andamento, não o resultado.
- **O controlador da aba** ([`src/orchestra-view.ts`](../src/orchestra-view.ts)) não tem teste automatizado além de abrir o comando da aba no teste de host; as regras dele (busca da CLI, argumentos, leitura dos jobs, botões por estado, validação das mensagens) são testadas em `test/orchestra.test.js`. A página (`media/orchestra.js`) roda num DOM mínimo em `test/orchestra-page.test.js`, que confere quando um pedido ou uma resposta sai da caixa; layout e foco num navegador de verdade não são testados.

Execução local em 2026-11-28, Linux x64, runner com Node 23.6.0, com um VSIX gerado da árvore de trabalho antes do release:

| Cenário | Editor | Resultado |
| --- | --- | --- |
| `test:orchestrator` (94 testes), `npm test` (419 testes), `test:package` | — | aprovado |
| `test:host --vsix --download-version 1.94.0` (16 verificações, 2 delas do orquestrador) | VS Code 1.94.0, Node do host 20.16.0 | aprovado, com o `TMPDIR` no home porque o `/tmp` não tinha lixeira |

Execução local do VSIX 1.4.0 (SHA-256 `2e0486c127736eaa6384825a18ad48e107c5244c623524c6cc11db2a6b97c556`) em 2026-12-02 e 2026-12-03, Linux x64, runner com Node 23.6.0:

| Cenário | Editor | Resultado |
| --- | --- | --- |
| `test:orchestrator` (172 testes), `npm test` (428 testes), `test:package`, `verify:package` | — | aprovado |
| `test:host --vsix --download-version 1.94.0` (16 verificações, 2 delas do orquestrador) | VS Code 1.94.0, Node do host 20.16.0 | aprovado, com o `TMPDIR` no home e a tela real (sem `xvfb-run`) |

## Registro da 1.0.0

Execuções locais com o VSIX 1.0.0 (SHA-256 `2801856e2ab1cec8565d8ebe7beb7d788a1b2dba2cbf7b70961be4cd8ae4bbc8`), em 2026-11-20, Linux x64, Node do runner 23.6.0:

| Cenário | Editor | Resultado |
| --- | --- | --- |
| `test:host` (14 jornadas, inclusive hook instalado → Node externo → recusa) | VS Code 1.147.0, Node do host 24.22.1 | aprovado |
| `test:host` (14 jornadas) | Cursor 3.30.14, API 1.128.0, Node do host 24.22.1 | aprovado |
| `test:host:contracts multi-window` | VS Code 1.147.0 | aprovado |
| `test:host:contracts lifecycle` | VS Code 1.147.0 | aprovado |
| `test:host:contracts official`, extensão oficial Claude Code 2.1.329 (linux-x64) | VS Code 1.147.0 | aprovado |

O SHA-256 se refere ao pacote testado nessa data, ainda com o nome `claude-code-launcher`. Depois dele, a extensão passou a se chamar `launcher-for-claude-code` (o nome anterior pertence a outro publisher no Marketplace), e o CHANGELOG e o manifesto mudaram. O código de runtime empacotado é o mesmo, mas o pacote distribuído tem outro hash; a evidência que vale para a distribuição é a da CI no commit publicado. Os limites da seção [Escopo da verificação](#escopo-da-verificação) continuam valendo: nenhum desses cenários comprova uma conversa autenticada.
