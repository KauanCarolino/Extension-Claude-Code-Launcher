# Changelog

O projeto segue [Versionamento Semântico](https://semver.org/lang/pt-BR/) a partir da 1.0.0. [English version](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/CHANGELOG.md).

## 1.10.0

### Adicionado

- **Modelos locais no Chat do Agent Lobby.** Escolha Local no seletor para baixar ou selecionar um modelo do Ollama. Use-o em sessão própria e troque manualmente para Codex ou Claude Code para continuar na mesma aba. Modelos do Hugging Face (`hf.co/...`) também podem ser baixados.

### Corrigido

- **Mudanças de comandos entre edições.** Quando um comando mudava um arquivo e o Claude o editava depois, na mesma resposta, a mudança do comando sumia da revisão. Agora as duas aparecem, na ordem.
- **Orquestrador: tarefas que vêm no repositório.** Uma tarefa commitada num repositório clonado não é mais retomada, nem sozinha quando a cota volta.
- **Orquestrador: repositório criado fora do passo.** Quando o modelo cria um repositório git fora dos arquivos do passo, a pasta vai para a cópia da tarefa em vez de derrubar a execução.
- **Orquestrador no Windows.** Um texto com `%NOME%` passado a um comando `.cmd` chega como foi escrito, sem virar o valor da variável.
- **Arquivos com linhas muito longas.** Comparar arquivos minificados não trava mais o editor.
- **Revisão depois de uma queda.** Uma queda no meio de uma gravação não deixa mais a revisão bloqueada nem a captura pausada, e um registro de posse vazio pode ser recuperado. Cada recuperação mantém só os três backups mais recentes.
- **Apagar todos os dados locais de revisão.** Os arquivos temporários que uma queda deixa também são apagados.
- **Busca com acentos.** Um estado novo no meio de um acento não troca mais a caixa de texto do painel.
- **Aviso de comandos de terminal.** `env` com um programa e `sort -uo` agora contam como comandos que podem mudar arquivos.
- **Pastas sem lixeira.** Quando o sistema não consegue mandar um arquivo para a lixeira, o aviso agora diz isso, cita a outra causa possível (outro programa usando o arquivo) e o que fazer. Nada é apagado em definitivo.

## 1.9.1 — 2026-12-30

### Corrigido

- **Recusar com formatação ao salvar.** A recusa não trava mais quando salvar muda o texto restaurado. Se uma operação interrompida não fecha mais, aceitar o arquivo inteiro a descarta.
- **Orquestrador: nada é apagado em definitivo.** Os arquivos que uma tentativa descartada não copia (protegidos, grandes ou além do limite) agora são movidos para a pasta da tarefa em vez de removidos.
- **Orquestrador: seus arquivos na worktree.** A worktree de uma tarefa com arquivos sem commit ou ignorados novos não é mais removida junto com eles: a tarefa pronta a mantém, descartar é recusado e arquivar os guarda antes, inclusive repositórios aninhados.
- **Arquivos grandes.** As edições revisadas mais antigas saem do histórico antes que os textos encham o limite de armazenamento da revisão.
- **Reduzir movimento.** Os ícones de carregamento param de girar em todas as telas, não só no chat.
- **Configurações do orquestrador.** Salvar troca o arquivo do projeto de uma vez, então uma gravação interrompida não o deixa pela metade.
- **Limites parados.** A tela inicial e o painel do chat agora consultam o uso de novo enquanto estão na tela, e **Atualizar** mostra **Atualizando…** até os valores chegarem.
- **Anexar arquivos.** O botão agora abre direto o seletor de arquivos, para qualquer tipo. Importar e exportar uma conversa foram para **Compartilhar contexto**.

## 1.9.0 — 2026-12-29

### Adicionado

- **Markdown completo no chat.** As respostas agora mostram tabelas, citações, listas aninhadas, listas de tarefas, níveis de título, itálico, riscado, divisórias e endereços da web.
- **Limites das assinaturas.** A tela inicial e um novo botão **Limites** na barra de status mostram quanto das janelas de 5 horas e da semana do Claude e do Codex você já usou, e quando cada uma volta. A barra muda de cor a partir de 80%. Nenhum pedido é enviado a um modelo.

### Mudado

- **Novo nome: Agent Lobby.** Antes chamada Launcher for Claude Code & Codex. Só o nome exibido mudou: o ID da extensão, as suas configurações e os atalhos de comando continuam os mesmos, e as atualizações chegam como antes.
- **Novo ícone.** Três agentes reunidos em volta do brilho da IA, como um lobby de IAs. O ícone da barra de atividades segue o mesmo desenho.
- **Navegação do painel com nomes.** A fileira de abas só com ícones deu lugar ao botão **Conversas** e ao menu **Mais áreas**, onde Skills, Plugins, Regras, Agentes, MCP, Permissões, Hooks, Orquestrador e Configurações aparecem com nome e ícone. O botão mostra a área aberta.
- **Cores do chat.** Todas as abas de conversa usam roxo. O Claude usa laranja e o Codex usa azul nos destaques das mensagens e da caixa de texto.
- **Agente em cada conversa.** A lista mostra a etiqueta Claude ou Codex nas conversas abertas e nas anteriores.
- **Cor de destaque.** O destaque do painel agora acompanha o tipo do tema (escuro, claro ou alto contraste). Personalizar `claudeCodeLauncher.pendingChangeForeground` continua mudando as marcas de mudança pendente, mas não mais o restante do painel.
- **Descrição e README.** Passam a apresentar a extensão inteira, não só a revisão, com imagens novas do chat, da equipe Claude + Codex e dos servidores MCP.

## 1.8.5 — 2026-12-29

### Adicionado

- As configurações agora mostram o cache do Codex junto ao do Claude no gráfico de disco e no total usado. A limpeza continua restrita ao Claude.

## 1.8.4 — 2026-12-28

### Adicionado

- No Chat do Launcher, arraste uma aba para mudar a ordem das conversas.
- No Launcher Chat, a etiqueta do arquivo aberto mostra as linhas selecionadas, e o agente recebe os números delas.
- Colar na caixa do chat um trecho recém-selecionado no editor insere um link para as linhas dele, que abre o arquivo ali.

## 1.8.3 — 2026-12-24

- Quando a cota acaba e só restam comandos em segundo plano, como um servidor, o Chat do Launcher pergunta antes de encerrá-los. Sem resposta, o mesmo agente continua o pedido quando a cota dele voltar, sem encerrar nada. Depois do horário de renovação informado, ele espera mais um minuto para retomar.
- A troca de agente ao atingir a cota agora vale também para uma resposta que o agente começou sozinho, ao fim de uma tarefa em segundo plano. Se o outro agente não estiver instalado, o pedido volta para a fila, pausado.
- Enquanto o chat espera a cota, **Parar** também interrompe uma resposta que uma tarefa em segundo plano acordou, e o pedido não some mais quando essa resposta termina.
- **Aceitar todos** e **Recusar todos** no painel de mudanças agem só nos arquivos listados, e não mais nos de outras conversas. O **Desfazer** de uma notificação desfaz a recusa que ela descreve.
- A cada atualização, o painel de mudanças recalcula só os arquivos que mudaram, o que evita as travadas com muitos arquivos pendentes. Ele não perde mais cliques durante uma atualização e mantém o foco do teclado. Um arquivo apagado pela IA pode ser recusado com a aba dele aberta.
- No painel de mudanças, **Desfazer pedido** só aparece quando há algo pendente. O resumo copiado mantém "Criou" para um arquivo editado depois de criado.

## 1.8.2 — 2026-12-24

- Quando a cota acaba, o Chat do Launcher envia automaticamente o pedido, o contexto e os anexos ao outro provedor (Claude Code ou Codex). Se ambos estiverem sem cota, mantenha a aba aberta para retomar no primeiro horário de renovação conhecido. Para desativar, acesse **Configurações → Geral → Trocar de agente ao atingir a cota**.
- O Orquestrador interrompe o descarte se a cópia de segurança falhar e confere o caminho da worktree antes de removê-la. Tarefas com imagens grandes voltam a aparecer na aba.
- O histórico exclui mais arquivos de credenciais por padrão e a lista de servidores MCP oculta senhas em URLs e cabeçalhos de autorização. A limpeza dos dados de revisão agora aceita até 10.000 entradas.
- Pastas abertas por link simbólico mostram as conversas, os plugins e os servidores MCP do projeto. O Orquestrador retoma sozinho uma tarefa parada por cota mesmo sem abrir a aba.

## 1.8.1 — 2026-12-23

- No chat, cada mensagem enviada ao Claude ganha **Voltar para antes desta mensagem**: o texto volta para a caixa e a conversa segue em uma cópia, sem o que veio depois. Você escolhe se os arquivos mudados dali em diante também voltam. O que você aceitou ou editou depois não é sobrescrito, e a conversa original continua no histórico.
- A aba Conversas tem um só botão **Nova conversa**. Com o Claude Code e o Codex instalados, ele pergunta qual abrir; para pular a pergunta, escolha o **Chat padrão** nas configurações.
- Em **Configurações → Geral**, dá para esconder as abas **Permissões** e **Hooks** do launcher.

## 1.8.0 — 2026-12-23

- O botão **Agentes e tarefas** fica ao lado do seletor de modelo e continua visível quando não há tarefas em segundo plano.
- Um anel ao lado de **Agentes e tarefas** mostra quanto do contexto está em uso. O clique abre o uso por categoria, com arquivos de memória, agentes, ferramentas MCP e skills, e o botão **Compactar**. O Codex informa só o total.
- O chat mostra os subagentes e os comandos em segundo plano do Claude Code e do Codex, de todas as abas. Em cada um dá para ver o tempo, os tokens, as ferramentas e o resultado, abrir o transcript e parar só ele.
- Ao recarregar a janela, a lista volta com os detalhes disponíveis e marca como parados os itens que estavam em andamento. A cópia local pode incluir saídas de comandos e é apagada ao fechar a aba.
- Nos detalhes de um subagente do Codex, aparece a mensagem do usuário que motivou a tarefa. Se o Codex não conseguir parar um comando isolado, o chat oferece reiniciar o agente da aba, encerrando todas as tarefas em segundo plano dessa aba.
- Trocar de agente ou fechar uma aba com algo rodando em segundo plano pede confirmação.
- No Windows, trocar de agente, fechar a aba ou fechar a janela encerra também os comandos que o Claude deixou em segundo plano. Antes eles continuavam rodando.
- O pedido de permissão de um subagente não expira mais quando a resposta principal termina, e mostra quem pediu.
- O chat aparece como ocupado quando o Claude volta a trabalhar sozinho ao fim de uma tarefa em segundo plano.
- No chat, o `+` exporta o contexto da conversa para um arquivo e importa o de outra pessoa. O agente recebe o contexto importado com a sua próxima mensagem.
- Ao reabrir uma conversa longa do Claude, o chat mostra até 32 MB dela, em vez de 4 MB.

## 1.7.0 — 2026-12-23

- O chat ganha um visual mais leve, com cores para distinguir agentes, tipos de ferramenta e estados de execução. O visual acompanha os temas claro, escuro e de alto contraste do editor.
- O Ponytail do chat compartilha nível, Details e contadores entre Claude e Codex na mesma aba, inclusive ao recarregar. Review e Audit recebem o contexto do outro agente imediatamente.
- O chat recupera pedidos interrompidos e a fila em pausa. Cada aba pode ter sua pasta e seu título. Use @ para adicionar contexto e Ctrl+F ou Cmd+F para buscar na conversa.
- Em **Modelo**, escolha **Equipe · Claude → Codex → Claude** para o Claude planejar e o Codex implementar após a confirmação. Depois dos testes, o agente que não fez a maioria dos passos revisa o diff. Se faltar cota ou acesso, o agente disponível pode assumir o planejamento ou a execução. Sem revisão cruzada do commit testado, o PR automático fica retido para você conferir em **Ver diff**. A escolha vale só para a tarefa, inclusive ao retomá-la, e ativa a revisão mesmo se o projeto tiver `review: false`.
- O chat mostra num formulário as perguntas do Claude, do Codex e dos servidores MCP, e pede permissão quando o Codex quer usar uma ferramenta MCP. `/clear` esvazia a aba. Se a conversa de uma aba foi apagada do computador, a aba avisa e segue como uma conversa nova.
- No Windows, aceitar ou recusar uma mudança enquanto a lista se atualizava não fazia nada. Agora a decisão é aplicada.

## 1.6.0 — 2026-12-22

### Adicionado

- **Chat do Launcher.** Uma view de chat na barra lateral secundária, ao lado do Claude Code e do Codex, para conversar com o Claude Code ou o Codex na mesma caixa de mensagem: agente, modelo, intensidade, modo de permissão, comandos com `/` e anexos, inclusive imagens e arquivos colados. As conversas ficam em abas, e o Claude Code e o Codex podem se revezar na mesma: quem entra recebe o que já foi dito e feito; cada resposta mostra o agente, o modelo e a intensidade que a escreveram; mensagens enviadas durante uma resposta entram numa fila que dá para reordenar, pausar e cancelar; os botões do topo abrem o histórico, as configurações e uma conversa nova; os arquivos citados nas respostas abrem no editor, na linha; respostas e blocos de código têm botão de copiar; e as abas voltam ao recarregar a janela. Usa o programa e o login das extensões oficiais.
- **Barra dos plugins no Chat do Launcher.** A barra que plugins do Claude Code, como o ponytail, desenham acima da caixa de mensagem aparece também no chat do launcher, com os botões funcionando. No Codex, que não tem essas barras, o chat monta a do ponytail, com os tokens no lugar do custo.
- **Login pelo launcher.** Sem login no Claude Code ou no Codex, o Chat do Launcher, a aba Conversas e o guia de primeiros passos mostram o botão **Fazer login**, que abre o login oficial num terminal.
- **Conversas do Codex na aba Conversas.** As conversas que você teve com o Codex nas pastas abertas aparecem na mesma lista, com a etiqueta **Codex**, e o clique as abre na extensão do Codex (`openai.chatgpt`). Elas são lidas de `~/.codex/sessions/` (ou `CODEX_HOME`), com o nome do índice do próprio Codex; execuções do orquestrador e subagentes ficam de fora.
- **Mudanças do Codex na revisão.** Com o Codex na máquina, **Ativar registro de mudanças** também instala a captura do turno em `.codex/hooks.json`, e os arquivos que o Codex muda aparecem na revisão como mudanças por comando. O Codex pede para aprovar os hooks uma vez no `/hooks` e só os roda em pastas confiáveis.
- **Nova conversa no Codex.** Com a extensão do Codex instalada, a aba Conversas ganha um botão que abre um agente novo do Codex numa aba.
- **Codex nas abas Skills, Regras e MCP.** As skills de `.agents/skills/`, `~/.agents/skills/` e `~/.codex/skills/`, os `AGENTS.md` do projeto e de `~/.codex/` e os servidores MCP do `config.toml` do Codex aparecem em grupos **Codex** próprios. Skills e `AGENTS.md` podem ser ativados, desativados e mandados para a lixeira como os outros; os servidores MCP são somente leitura.

### Mudado

- **Textos de boas-vindas revisados.** O guia de primeiros passos, a descrição da extensão e as telas iniciais foram reescritos, com linguagem mais clara e menções ao Codex onde faltavam.
- **Os textos da revisão não citam só o Claude.** Comandos, configurações e mensagens do painel sobre mudanças passam a dizer "IA", porque as mudanças podem vir do Claude ou do Codex.
- **Nome novo: Launcher for Claude Code & Codex.** Só o nome exibido mudou: o ID da extensão, as suas configurações e os atalhos dos comandos continuam iguais, e as atualizações chegam como antes.

### Corrigido

- **Troca de agente na mesma aba.** Se uma conversa do histórico ainda não carregou, trocar entre Claude e Codex tenta carregar o contexto na aba atual. Se falhar, mantém a conversa original para tentar novamente, sem abrir uma aba vazia.
- **Opção nova depois de atualizar.** Quando só as extensões reiniciam, a aba Configurações pede para recarregar a janela em vez de mostrar o erro do editor.

### Interno

- O workflow de release reaproveita uma release do GitHub que já exista para a tag e só troca o VSIX dela, e os testes de host repetem o download do editor. Os testes de host apontam o `CODEX_HOME` para uma pasta temporária, então nunca leem as sessões reais do Codex.

## 1.5.0 — 2026-12-14

### Adicionado

- **Aba Plugins.** Lista os seus plugins do Claude Code por escopo e permite abrir, ativar, desativar, instalar dos marketplaces já configurados e desinstalar. Tudo passa pelo `claude plugin`, e desinstalar mantém os dados que o plugin salvou. Comando novo **Mostrar plugins**.
- **Aba Configurações.** A última aba da view do launcher reúne as opções da própria extensão: idioma da interface, item na barra de status, revisão das mudanças, histórico local e orquestrador. As mudanças vão para as suas configurações de usuário. Ela também mostra quanto espaço o cache do Claude ocupa (temporários das sessões, logs e sobras), com um gráfico de pizza da parte dele no disco, e tem um botão que manda para a lixeira o que está sem alteração há mais de 7 dias. Comando novo **Mostrar configurações**.
- **Orquestrador: imagens externas.** Anexe imagens PNG, JPEG, GIF ou WebP diretamente de fora do repositório. O planner recebe o conteúdo visual pelo Claude ou Codex, e a tarefa guarda uma cópia para retomar e replanejar (5 MB por imagem, 20 MB no total).
- **Orquestrador: arquivos de contexto.** **Anexar arquivos**, no formulário do pedido da aba Orquestrador (e `--context <arquivo>` na CLI, em `plan`, `run` e `replan`), envia especificações, exemplos ou anotações junto com o pedido. Um arquivo do repositório vai pelo caminho: o planner o lê e o repassa aos passos que precisam dele. Um arquivo de texto de fora do repositório vai inteiro para o planner (até 60.000 caracteres). O card da tarefa lista os arquivos anexados.
- **Orquestrador: a troca por cota leva o trabalho em andamento.** Quando um modelo atinge a cota no meio de um passo ou de um reparo, o outro modelo recebe as edições não commitadas e um aviso para terminá-las, em vez de recomeçar da árvore limpa. Vale nos dois sentidos, do Claude para o Codex e do Codex para o Claude. O plano e os passos commitados já passavam; a conversa do modelo não passa.
- **Orquestrador: retomar quando a cota volta.** Quando a mensagem de limite diz a hora em que a cota volta, a tarefa guarda essa hora e o card a mostra. Com a configuração nova `claudeCodeLauncher.orchestrator.autoResume` (ligada por padrão), a aba retoma a tarefa nessa hora, com o VS Code aberto. No terminal, `orquestra resume <id> --wait` espera por ela.
- **Orquestrador: revisão cruzada.** Com `"review": true` no `.orquestra/project.json` (ou **Revisão cruzada** nas configurações do orquestrador), depois do teste verde o outro modelo revisa o branch só lendo. Os problemas que ele acha viram um reparo; os que sobram aparecem no card e no PR, e um PR automático espera por você. Projetos novos criados pela aba já vêm com ela ligada.
- **Orquestrador: uma worktree por tarefa.** Com `"worktree": true` (ou **Uma worktree por tarefa**), a tarefa roda numa worktree git própria em `~/.orquestra/worktrees/`, então o seu checkout nunca troca de branch e você continua editando enquanto ela roda. `"setup"` (por exemplo `npm ci`) prepara a worktree nova. A worktree some quando a tarefa passa, é descartada ou arquivada, e o card tem um botão para abri-la numa janela nova.
- **Orquestrador: reparos que pedem uma pessoa.** Um reparo que só apaga linhas, ou que mexe em arquivos de teste ou de tradução, pode deixar o teste verde sem consertar nada. Ele continua sendo commitado, mas fica marcado: o corpo do commit diz por quê, o `orquestra status` e o card da tarefa o listam, o corpo do PR tem uma seção "Repairs to check", e um PR automático espera você conferir e abrir o PR (`orquestra resume <id> --pr`).
- **Orquestrador: `orquestra --version`.** A CLI agora tem versão própria, 0.1.0, num semver só dela, separado do da extensão (a 1.4.0 a levava como 0.0.1). As mudanças dela ficam aqui, em "Orquestrador".
- **Orquestrador: `ORQUESTRA_DEBUG=1`** mostra as falhas que não param a CLI, como um arquivo temporário que não saiu ou um processo que já tinha terminado, com o lugar e o motivo.

### Mudado

- **Orquestrador: o PR só sai do commit testado.** O teste do projeto começa com a árvore limpa, e a tarefa para se o branch, o commit ou os arquivos mudarem enquanto ele roda. Quando a tarefa mexeu no que a valida (arquivos de teste, configuração de teste ou scripts que o comando de teste usa), o PR automático espera por você. O card tem o botão **Ver diff**, e `orquestra diff <id>` mostra o mesmo no terminal.
- **Orquestrador: um passo é corrigido no lugar em vez de refeito.** Quando a checagem curta falha, ou o modelo fica sem turnos depois de já ter editado arquivos, o mesmo modelo recebe mais uma chamada com as edições não commitadas e o que falta, e as termina em vez de começar de novo. Só se essa chamada também falhar as mudanças são descartadas (com cópia, como antes) e o passo é tentado de novo.
- **Orquestrador: arquivos fora do passo são revertidos, não o passo inteiro.** O orquestrador devolve esses arquivos ao que eram (uma cópia vai para `.orquestra/jobs/<id>.runs/`) e mantém o resto do trabalho do passo. O passo só falha quando não sobra nada depois disso.
- **Orquestrador: tetos de turnos.** O caminho curto agora começa com 6 turnos em vez de 4. O teto de cada caminho também aprende com os turnos que passos reais do Claude usaram (o percentil 90, a partir de 8 passos, nunca abaixo do teto fixo), guardados em `~/.orquestra/calibration.json`.
- **Orquestrador: o corpo do commit vem do diff.** Cada commit de passo e de reparo lista os arquivos que muda, com as linhas que entram e saem, lidos do git. O resumo que o modelo deu continua lá, marcado como palavras dele, que nada confere contra o diff.
- **Orquestrador: o commit de reparo diz qual teste falhava.** `Repair 1: fix failing test "adds"` em vez de `Repair 1: fix failing test`, com os testes que falhavam listados no corpo. Os nomes são lidos da saída do node:test, jest, vitest, pytest, `go test` e `cargo test`; com outro runner, o assunto cita o comando de teste e o código de saída.

### Corrigido

- **Orquestrador: um modelo para a revisão.** `models.<cli>.review` no `.orquestra/project.json` (e **Revisão** nos modelos das configurações do orquestrador) agora escolhe o modelo do revisor. Antes, a CLI recusava essa chave e a revisão sempre rodava no modelo de `plan`, que continua sendo o padrão.
- **Orquestrador: Parar não trava mais.** No macOS e no Linux, uma CLI que ainda roda 10 segundos depois de **Parar** recebe SIGKILL, e a aba não fica mais em "parando" para sempre.
- **Orquestrador: uma lista de modelos do Codex.** Nas configurações do orquestrador, cada etapa do Codex agora é uma lista dos modelos que o CLI do Codex mostra para a sua conta (lida do cache dele, `~/.codex/models_cache.json`), mais **Outro modelo…** para um nome digitado. Antes era só um campo de texto. Sem esse cache, continua sendo.
- **Orquestrador: retomar quando a cota volta, em todas as pastas.** Com várias pastas no workspace, uma tarefa pausada por cota é retomada sozinha em qualquer uma delas, não só na pasta escolhida na aba.
- **Orquestrador: um lock que não sai é avisado.** Quando a CLI não conseguia apagar o próprio arquivo de lock no fim, ela não dizia nada, e o comando seguinte dizia que a tarefa ou o repositório estava ocupado. Agora ela avisa com o arquivo a apagar, e o erro "could not take the lock" diz o motivo.
- **Aba Orquestrador: menos disco enquanto uma tarefa roda.** A aba redesenha a cada linha do log ao vivo, e cada redesenho lia o `.orquestra/project.json` e procurava o repositório git de cada pasta do workspace, de forma síncrona. Agora o arquivo só é lido quando mudou, sem bloquear, e as pastas só são procuradas de novo quando o workspace muda ou a aba é atualizada.
- **Revisão: arquivos grandes podem ser aceitos.** Um arquivo acima de 512 KB que o Claude criou ou mudou ficava bloqueado na revisão, e **Aceitar** e **Aceitar todos** falhavam, porque não havia cópia do antes e do depois. Aceitar não mexe no arquivo, então agora funciona. **Recusar** continua bloqueado, já que sem a cópia não dá para confirmar o que seria restaurado.
- **Captura: exclusões mais amplas e sem diferença de maiúsculas.** `SECRET.PEM` ou `.ENV` agora caem nas mesmas exclusões que `secret.pem` e `.env`, como já acontece nos discos do Windows e do macOS, tanto na cópia do conteúdo quanto no pedido e na explicação guardados. O padrão `**/credentials.json` virou `**/*credential*`, que também pega nomes como `gcp-credentials.json`. Se você mudou `claudeCodeLauncher.historyExcludedPatterns`, a sua lista continua valendo.
- **Captura: conteúdo desconhecido não vira arquivo vazio.** Um arquivo que não pôde ser lido no início do turno aparece como conteúdo desconhecido, e não como arquivo existente sem texto. Arquivos ilegíveis e nomes que o registro não aceita marcam o turno como incompleto em vez de sumirem da lista.
- **Revisão: estado corrompido é recusado.** Um estado de revisão ilegível ou perdido bloqueia a revisão em vez de cair no formato antigo e descartar decisões. Uma cópia guardada com o mesmo nome e outro conteúdo é recusada, nunca sobrescrita. No macOS e no Linux, a troca do arquivo de estado é gravada no disco antes de seguir, e uma queda de energia não traz o estado anterior de volta.

## 1.4.0 — 2026-12-03

### Adicionado

- **Aba Orquestrador (experimental).** Uma aba nova na view do launcher envia um pedido à CLI `orquestra`, que planeja, executa cada passo no Claude Code ou no Codex com o login de assinatura de quem roda, faz um commit por passo num branch `orquestra/<id>-<slug>`, roda o teste do projeto e, se pedido, abre o PR. O plano aparece como um card antes de qualquer edição: **Confirmar e executar** ou **Descartar plano**. Enquanto um comando roda, a aba mostra o log ao vivo e um botão **Parar**, e um job interrompido continua com **Retomar** ou **Retomar descartando sobras**. A extensão nunca roda `git` nem `gh`: só a CLI. O projeto é configurado em `.orquestra/project.json` (comando de teste, branch base, lista de bloqueio, remoto). Comando novo **Mostrar orquestrador**. Veja `orchestrator/README.md`.
- O `.vsix` leva a CLI `orquestra` num arquivo só (`dist/orchestrator/cli.js`, gerado pelo esbuild, com os textos de cota embutidos), então a aba funciona sem clonar o repositório nem rodar `npm link`.
- Configuração `claudeCodeLauncher.orchestrator.cliPath` (escopo da máquina) para apontar a aba para outra cópia da CLI. Vazia, a aba usa o orquestrador compilado ao lado da extensão (desenvolvimento), depois a CLI que vem na extensão e, por fim, o `orquestra` do PATH.
- **Uma conversa sobre o plano.** Quando o pedido é vago demais, o planner faz até três perguntas em vez de adivinhar: **Responder e planejar**, ou **Planejar sem responder** para ele seguir com as melhores suposições. Um plano ainda não confirmado aceita **Pedir mudanças** ("tire o passo 6, junte 5 e 7"), que planeja de novo a partir do plano anterior, e uma lixeira em cada passo. A CLI tem `orquestra replan <id>`, `orquestra skip <id> <passo>` e `orquestra resume --skip <passo>` para o mesmo.
- **O card do plano mostra o que você aprova:** quando cada passo está pronto (`doneWhen`), todos os arquivos que ele pode mudar e as referências que só lê, o caminho e o teto de turnos, o total de turnos e para onde o PR iria.
- **Teste na base.** Logo depois do plano, o teste do projeto roda uma vez no commit de partida. O card diz se ele já falha, e um teste que deixa arquivos na árvore para a tarefa antes que um reparo os commite. `"baselineTest": false` no `.orquestra/project.json` desliga.
- **Paradas que dizem o que fazer.** Cada parada leva um código que a aba traduz, com as ações que servem: **Tentar com mais turnos**, **Tentar com codex** (ou claude), **Pular o passo**, **Continuar no chat** (copia o contexto da tarefa e abre uma conversa nova do Claude Code) e **Arquivar** (`orquestra archive <id>`, que mantém o branch). Uma notificação avisa quando a tarefa termina ou para.
- **Andamento ao vivo.** O log ao vivo mostra cada ferramenta que o modelo usa e o turno em que ele está.
- **Consumo no card:** o que os CLIs informaram, e quanto disso foi para tentativas descartadas.
- O `.orquestra/project.json` aceita `language` (o idioma do plano e do assunto dos commits; sem ele, o idioma do pedido) e `models` (um `--model` por caminho em cada CLI, para o caminho curto usar um modelo menor).

### Mudado

- Um passo que acabou no teto de turnos ganha o dobro na tentativa seguinte, inclusive depois de retomar, até 40, e o teto cresce com os arquivos e as referências do passo. Antes, toda nova tentativa batia no mesmo teto.
- O pull request vai para o branch de onde a tarefa partiu quando o commit de partida ainda não está no `baseBranch`, para ele nunca levar commits que não são da tarefa.
- O título inteiro do passo fica guardado e vai para o worker; antes, era cortado em 200 caracteres no meio da palavra. O resumo do worker sobre o que mudou vai no corpo do commit e no PR.
- Um checkout trocado de branch no meio de um passo agora para a tarefa com esse motivo, sem descartar nada. Antes, aparecia como um commit que o orquestrador não criou.
- Antes de descartar uma tentativa, os arquivos dela são copiados para `.orquestra/jobs/<id>.runs/` (menos os da lista de bloqueio): a árvore de trabalho é a mesma em que você edita. Só uma tarefa por vez usa a árvore (`.git/orquestra.lock`).
- Uma tarefa cujo branch foi apagado depois de ter passos commitados para, em vez de recriar o branch e refazer os passos.
- Um reparo só pode mudar os arquivos do plano, e `.orquestra/` está sempre na lista de bloqueio: nenhum modelo apaga o teste nem troca o comando de teste pelo qual é julgado. Com o Claude, a lista de bloqueio também vira regras de permissão `Read(...)` e `Edit(...)`, e um segredo nem é lido.
- Só uma chamada de modelo que falhou pode ser cota, e a saída do Codex guardada para essa conferência deixa de fora o que os comandos dele imprimiram. Antes, uma resposta ou um `grep` que citasse o texto de um limite bloqueava o modelo.
- Um teste vermelho ou uma checagem curta que deixa arquivos na árvore para a tarefa antes que um reparo ou o passo seguinte os commite.
- Abrir o PR de uma tarefa que já passou não exige mais a árvore limpa nem troca o seu checkout.
- Confirmar um plano com a árvore suja não grava nada, e o plano continua podendo mudar ou ser descartado; antes, o job ficava confirmado e não aceitava mais novo plano nem descarte. Um `--pr` que o `gh` não consegue abrir não fica mais preso à tarefa.
- Arquivos que mudam enquanto o planner, que só lê, percorre o projeto aparecem como provavelmente seus, em vez de pedir para desfazer o que o planner "editou".
- Um passo sem arquivos listados diz ao worker que ele pode editar qualquer arquivo fora da lista de bloqueio (antes dizia "nenhum listado").
- Os locks são criados de forma atômica e um lock abandonado é retomado com segurança; no Windows, a aba apaga os locks de uma CLI que ela parou à força.
- `.git/` fica fora do alcance dos modelos: uma escrita no config ou nos hooks do git (inclusive o `config.worktree` e a pasta de um `core.hooksPath`) para a tarefa com um código próprio antes de o git rodar de novo, sem descartar nada; um hook dentro da árvore que o `git status` mostra segue a lista de arquivos do passo. O Parar também encerra o que um modelo deixou rodando em segundo plano depois de sair. Um teste que terminou não espera mais o timeout por causa de um processo em segundo plano que ele abriu; o PR só sai do commit que passou no teste; confirmar depois de um commit em cima da base faz o branch nascer dele; um reparo parado no meio pode ser retomado descartando as sobras; um `.orquestra/project.json` recém-criado ganha o aviso de commitá-lo; em desenvolvimento, a aba roda a CLI compilada por último.
- Enquanto um comando roda, a aba atualiza só o log ao vivo, e o que você digita (inclusive acentos com tecla morta) não é recriado a cada linha de log.
- Na aba, **Planejar sem responder** e **Tentar de novo** param no plano novo para você revisar; não o confirmam mais sozinhos. Um plano refeito depois que o checkout mudou parte do commit que está no checkout agora. Com a pasta do workspace dentro de um repositório, a aba lê os jobs na raiz do repositório, onde a CLI os grava. Um `.cmd` em `claudeCodeLauncher.orchestrator.cliPath` roda no Windows.
- Na aba, o pedido digitado só sai da caixa quando um job nasce dele, e o rascunho sobrevive a fechar a view, também com a CLI ainda rodando: um pedido que virou job com a view escondida não volta para ser planejado duas vezes. A escolha de modelo é o modelo da tarefa (ele planeja e executa os passos), e **Abrir PR no final** fica em cada card de plano; desmarcá-la num job que já tinha pedido PR agora desiste dele de fato (`orquestra resume --no-pr`).
- **Pedir mudanças** que não dá plano novo (cota, nenhum modelo pronto, plano inválido) diz que o plano mostrado é o anterior e mantém o seu texto na caixa; antes, o plano antigo aparecia como pronto, com a dica de retomar. A mudança também sai da conversa, o plano anterior mantém o commit em que foi feito e o teste na base dele, e o `orquestra replan` sai com 1 e avisa.
- A aba não oferece mais pular o único passo que sobrou no plano (a CLI recusa); ela aponta para **Arquivar**. Um passo que já está no teto de 40 turnos não recebe mais a oferta de "mais turnos".
- Os comandos git do próprio orquestrador (troca de branch, commit, reset) não rodam hooks, então um hook que um modelo escreveu na árvore nunca roda fora do sandbox dele. Os commits dos passos também pulam o `pre-commit` e o `commit-msg` do projeto; o push continua rodando o seu `pre-push`. Retomar a partir de outro branch usa o `.orquestra/project.json` do branch da tarefa. Um comando encerrado no timeout não fica mais preso a um processo que saiu do grupo. Um reparo depois de um passo sem arquivos listados é informado de que pode editar qualquer arquivo, como o runner já permitia. Entradas do `deny` escritas como `./caminho`, `/caminho` ou `pasta/` agora valem, `{a,b}` e `[abc]` são recusados em vez de não protegerem nada, e timeouts acima de um dia são recusados (o Node os dispararia na hora).
- Mais chaves do `.git/config` contam como mudança feita por um modelo: `core.worktree`, `core.sshCommand`, `diff.external`, os comandos `uploadpack` e `receivepack` e a URL de um remoto, `credential.*`, `gpg.*` e `url.*`. Chaves que não rodam nada, como os metadados de branch do editor ou o `gh-resolved` do `gh`, não param mais a tarefa, e o husky reescrevendo seus hooks com o mesmo texto não é mudança. Um segredo renomeado para um nome permitido no branch continua impedindo o PR de sair, assim como um passo que editou um hook rastreado.
- Uma checagem curta que desfaz a mudança do worker é uma tentativa sem mudança (`no_change`), e não um erro num commit vazio. Um planner que falha duas vezes sem plano para como falha do planner, não como plano inválido. O `list` deixa os passos pulados fora do total, então uma tarefa com passo pulado também chega ao fim. Um teste na base parado no meio roda de novo ao confirmar, e o que ele deixou não é atribuído a você. No Linux, um lock cujo pid agora pertence a outro programa é retomado.

### Interno

- `orchestrator/`: a CLI `orquestra`, com testes próprios (`npm run test:orchestrator`) e binários falsos de `claude`, `codex` e `gh`, para nenhum teste gastar cota.
- O assunto do commit de um passo tem no máximo 72 caracteres, cortado na última palavra inteira, e o título completo vai no corpo. O planner é instruído a escrever títulos desse tamanho.
- O teste do pacote confere que o `.vsix` leva `dist/orchestrator/cli.js`, que a CLI roda sem `node_modules` e que o código-fonte do orquestrador fica de fora.
- Testes do orquestrador: 45 novos em `orchestrator/test/` (`flow-edges`, `modules` e `platform`) para os caminhos que param um job, cada campo do `project.json`, processos e timeouts, busca dos binários, linhas de comando do Windows (simuladas) e a pergunta `[y/N]` num terminal de verdade. `test/orchestra-contract.test.js` roda a CLI empacotada em jobs inteiros que o código da aba depois lê. No modo `--vsix`, o teste de host roda a CLI instalada no Electron do editor (Node 20.16 no VS Code 1.94).
- Testes do orquestrador: mais 78 em `orchestrator/test/` (`adapters`, `guards` e `plan-flow`, 172 no total) para a conversa sobre o plano, os turnos, os modelos por caminho, o teste na base, o fluxo de andamento, o `.git` fora de alcance, os locks e a base do PR. `test/orchestra-page.test.js` roda a página da aba num DOM mínimo para conferir quando um pedido ou uma resposta sai da caixa, e `test/orchestra.test.js` cobre os botões e os códigos de parada novos.
- Módulos novos do orquestrador: `src/text.ts` (cortes em palavra inteira para assunto de commit, título de PR e linhas de status) e `src/providers/progress.ts` (as linhas de andamento de uma chamada de modelo, no máximo 200 por chamada).
- A mensagem da aba quando a CLI não é encontrada não pede mais para compilar o orquestrador nem rodar `npm link`: a CLI vem com a extensão, então ela aponta para a configuração.
- Documentação: seção do Orquestrador nos READMEs, em `docs/REFERENCIA.md` e em `docs/VERIFICACAO.md`, e os comandos, a versão do Node e os testes em `orchestrator/README.md`.

## 1.3.1 — 2026-12-09

### Mudado

- O botão **Nova conversa** da view do launcher começa a conversa na barra lateral oficial, não mais em aba. Ele nunca troca a conversa de uma aba aberta nem muda `claudeCode.preferredLocation`.
- **Aceitar tudo** registra todos os arquivos numa gravação só: centenas de arquivos levam um instante, não dezenas de segundos.
- A confirmação de recusa cita os arquivos marcados como mudados por comando, porque o que você ou outro programa salvou durante a resposta também aparece assim.

### Corrigido

- **Captura por comando:** um arquivo que já existia, mas não estava na lista inicial (mais de 5.000 arquivos, disco lento, `.gitignore` mudado no meio do turno), era registrado como criado pelo Claude, e recusá-lo o mandava para a lixeira. Arquivos intocados agora ficam de fora e, na dúvida, o "antes" fica desconhecido.
- **Captura por comando:** a edição de outra conversa no mesmo projeto, ou com o caminho escrito de outro jeito (`c:\` e `C:/`), era registrada de novo como comando.
- **Captura por comando:** uma cópia gravada pela metade (disco cheio ou hook interrompido) travava a captura de todos os turnos seguintes.
- Decidir o último trecho de um arquivo em que a quebra de linha final ou o tipo de quebra também mudou deixava o arquivo pendente sem nada para revisar.
- Com mais de 400 edições, o registro era podado, e a captura pausada, a cada edição nova. Agora ele desce para 300 de uma vez.
- Salvar as configurações do Claude pelo launcher mantém as permissões do arquivo e um link simbólico.
- Ler arquivos de dados pequenos não reserva mais até 128 MB.

## 1.3.0 — 2026-11-25

### Adicionado

- Configuração `claudeCodeLauncher.showStatusBarItem` (padrão ligado) para esconder o item **Claude** da barra de status.
- CHANGELOG, referência e verificação em inglês (`CHANGELOG.md`, `docs/REFERENCE.md` e `docs/VERIFICATION.md`). As versões em português ficam em `CHANGELOG.pt-BR.md`, `docs/REFERENCIA.md` e `docs/VERIFICACAO.md`.

### Mudado

- **Captura por comando:** passam a valer os `.gitignore` de todas as pastas do projeto, não só o da raiz, com as regras do git: negações (`!`), classes (`[abc]`), padrões só para pastas (`dir/`) e a última regra que casa decidindo. Em monorepos, a saída de build dos subprojetos deixa de aparecer como mudada por comando e de consumir o limite de 5.000 arquivos. Um padrão como `dist/` agora vale só para pastas, como no git; antes ignorava também um arquivo chamado `dist`.
- A extensão é empacotada num arquivo só (`dist/extension.js`, gerado pelo esbuild) em vez de um módulo por arquivo-fonte, o que encurta a ativação. O VSIX deixa de levar os 36 módulos de `out/`.
- A lista de conversas usada para reconhecer a aba de chat em foco é reaproveitada entre trocas de aba até um transcript mudar (ou por no máximo 30 s), em vez de ser relida a cada troca.

### Interno

- Do `ChangesController` saíram `change-metadata.ts` (explicação e pedido lidos do transcript), `review-resource.ts` (leitura e escrita dos arquivos revisados) e `review-report.ts` (aviso do resultado de uma decisão). Do `media/changes.js` saíram `changes-time.js` (datas) e `changes-diff.js` (linhas do diff).
- `extension.ts`: um ouvinte de troca de abas em vez de dois, e comentários de volta às funções que descrevem.
- Dois testes dependentes de tempo falhavam às vezes em máquinas carregadas: o da saída com erro depois do relatório (`host-runner.test.js`), cujo prazo de espera era igual ao atraso da saída, e o da troca de aba (`catalogs.test.js`), que esperava 300 ms por uma releitura de 250 ms mais o disco. Agora têm folga e esperam a condição.
- Testes novos das regras do `.gitignore` e de `.gitignore` aninhados em `hook-turn.test.js`.
- O contrato `lifecycle` instancia o controlador e a view do launcher a partir do bundle instalado (`dist/extension.js`), em vez dos módulos de `out/`, que deixaram de ir no pacote.

## 1.2.9 — 2026-11-22

### Adicionado

- **Captura por comando.** O que comandos de terminal, ferramentas MCP e geradores mudam entra na revisão como **Mudou por comando** (ou **Criou por comando**), com antes e depois, e pode ser aceito, recusado e desfeito como qualquer edição. Com o registro ativo, o launcher instala também handlers em `UserPromptSubmit`, que anota o estado do projeto e guarda cópias dos arquivos de texto, e em `Stop`, que compara e grava o que mudou e não foi explicado por uma edição capturada. Pedido e explicação vêm da última chamada de terminal do turno no transcript. Ficam de fora `.git`, `node_modules`, `.claude`, o `.gitignore` da raiz, as exclusões de privacidade e binários. Há limites de 5.000 arquivos, 4 s de percurso e 200 mudanças por turno, e as cópias ocupam no máximo metade do orçamento e 2.000 arquivos. Configuração nova `claudeCodeLauncher.captureCommandChanges` (padrão ligado); instalações com o registro ativo ganham os handlers novos no reparo automático. Com a captura configurada, o aviso de comandos de terminal deixa de aparecer.
- **Abas Permissões e Hooks.** Permissões lista as regras `allow`/`ask`/`deny` dos `settings.json` local, do projeto, do usuário e da organização, com o `defaultMode` e a regra encoberta por um tipo mais forte; cria e remove regras nos três primeiros. Hooks lista cada handler com evento, matcher, tipo e comando sem segredos aparentes, e marca os do próprio launcher. Comandos **Mostrar permissões** e **Mostrar hooks**.
- **Aceitar ou recusar o trecho no cursor**, com `Alt+Shift+Y` e `Alt+Shift+N` (`Ctrl+Alt+Y` e `Ctrl+Alt+N` no macOS).
- **Aceitar pedido**, ao lado de **Desfazer pedido**, para os arquivos cujas mudanças vieram todas daquele pedido.
- **Copiar resumo das mudanças**: markdown das mudanças visíveis, agrupadas por pedido, com arquivo, ação, linhas, estado e a explicação do Claude, pronto para a descrição de um PR.
- Screenshots e GIF no README, gerados das páginas reais das views por `scripts/screenshots.cjs`.

### Mudado

- **Janelas remotas.** O manifesto declara `extensionKind: ["workspace"]`, o mesmo lugar onde roda a extensão oficial. Numa janela remota, **Mostrar no sistema** revela no Explorer ou copia o caminho, o diagnóstico de captura informa o ambiente, e a falta de lixeira (comum em contêineres) para a recusa de um arquivo criado com o motivo `trashUnavailable`, sem apagar em definitivo. O comportamento remoto está documentado em `docs/REFERENCIA.md`; WSL, SSH e dev containers não têm teste automatizado.
- A barra de abas da view do launcher ficou mais compacta para caber sete abas na lateral estreita.

### Corrigido

- O rótulo do trecho no diff ("linhas 3–9 (7 linhas)") continuava em português com a interface em inglês.
- **Cursor: o chat abria dentro do Explorer.** O Cursor recusa contêineres de barra lateral secundária, e a view de barra lateral da extensão oficial vai parar no Explorer, junto de Estrutura e Linha do tempo. O item **Claude** da barra de status e o comando **Abrir chat na barra lateral** chamavam essa barra lateral e ainda gravavam `claudeCode.preferredLocation: "sidebar"`, de modo que o botão **✻ Claude Code** da oficial também passava a abrir no Explorer. Quando a view da barra lateral existe mas o contêiner dela não, o launcher mostra a aba de chat já aberta ou abre uma nova, e não altera a preferência. No VS Code, e em versões anteriores à 1.106 (em que a oficial usa a Activity Bar), nada muda.

### Interno

- Hook: `runTurn` (fases `turn-start` e `turn-end`), `putBlob` compartilhado com a captura por edição e globs pré-compilados. O hook não escreve na saída, porque a do `UserPromptSubmit` iria para o Claude.
- `hooks.ts` descreve os handlers por evento, fase e matcher; `inspectHookConfiguration` informa também `turn`. A limpeza completa reconhece `turns/` e `turn-blobs/`, e a manutenção recolhe manifestos de turno com mais de 7 dias.
- Módulos novos: `settings-catalog.ts` (permissões e hooks, sem dependência do editor) e `remote.ts`.
- Testes novos: `hook-turn.test.js`, `turn-capture.test.js`, `review-conveniences.test.js`, `remote.test.js`, configuração dos handlers de turno em `hooks-config.test.js`, permissões e hooks em `catalogs.test.js` e o atalho do cursor em `inline.test.js`. A suíte também passou num contêiner `node:22-bookworm-slim` com usuário sem privilégios.

## 1.2.0 — 2026-11-22

### Adicionado

- **Interface em inglês.** A interface segue o idioma do editor: português quando ele está em português, inglês nos demais. A opção nova `claudeCodeLauncher.language` (`auto`, `en`, `pt-br`) fixa o idioma; com o editor em inglês, use `pt-br` para manter a interface como antes. Títulos de comandos e configurações vêm de `package.nls.json` (inglês) e `package.nls.pt-br.json`.
- **Passo a passo de primeiros passos** (walkthrough), com cinco etapas que se marcam sozinhas: instalar o Claude Code, abrir a pasta, ativar o registro, começar uma conversa nova e revisar. Comando **Abrir o passo a passo**, também no menu `…` da view do launcher e no convite para ativar o registro.
- Com o registro ativo e nenhum evento do hook observado, o painel **Mudanças** mostra **Registro ativado: falta uma conversa nova**, com o botão **Nova conversa**, em vez de "Nenhuma mudança ainda".
- **Aviso de comandos de terminal.** O painel lê do transcript os comandos Bash e PowerShell que o Claude pediu na conversa em foco (ou nas conversas com pendências) e avisa quando algum pode ter alterado arquivos fora da captura, com o nome dos programas e o atalho **Conferir no controle de código-fonte**. Comandos só de leitura reconhecidos não contam. Nada novo é instalado nos hooks e o texto dos comandos não é mostrado.
- **Workspaces com várias pastas** nas abas **Skills**, **Regras**, **Agentes** e **MCP**: as origens do projeto são lidas de cada pasta local, cada item mostra a pasta, e criar no projeto pergunta em qual pasta. Aprovar ou recusar um servidor do `.mcp.json` grava na pasta dele. Com uma pasta só, nada muda.
- Workflow semanal **Compatibility with latest editor and Claude Code** (`.github/workflows/compat.yml`): instala o VSIX e roda a jornada do hook e o contrato `official` no VS Code estável mais recente, com a versão atual da extensão oficial (`scripts/install-official-extension.cjs`).

### Mudado

- README curto, em inglês, para a página do Marketplace, com a versão em português em `README.pt-BR.md`. O detalhe completo foi para `docs/REFERENCIA.md`.

### Interno

- `typecheck` passa a conferir o hook (`tsconfig.hooks.json`) e as páginas das views (`tsconfig.webview.json`), e `lint` cobre `hooks/` e `media/`. Um caminho do hook que o TypeScript não via como retorno ganhou `return` explícito, sem mudança de comportamento.
- Do `ChangesController` saíram `capture-setup.ts` (script, política e handlers da captura), `housekeeping.ts` (retenção e coleta) e `owned-file.ts` (escrita atômica dos dados próprios).
- Tradução: `src/i18n.ts` e `media/l10n.js`, dicionário em `l10n/en.json` e `scripts/l10n-check.cjs`, que lista frases sem tradução. A página recebe `actionKind` para não depender do rótulo traduzido da ação.
- Testes novos: `test/l10n.test.js`, `test/shell-activity.test.js`, multi-root em `catalogs.test.js` e `skills.test.js`, e o painel renderizado em inglês em `review-ui.test.js`.

## 1.1.0 — 2026-11-21

### Adicionado

- Abas **Regras**, **Agentes** e **MCP** na view do launcher, no formato da aba **Skills**: busca, filtros por origem, criação e ações em cada linha.
  - **Regras:** `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/**/*.md` do projeto e os equivalentes globais, além do `CLAUDE.md` gerenciado pela organização (somente leitura). Mostra os globs de `paths`, ativa e desativa por `.md.disabled`, cria regras com `paths` opcional e exclui para a lixeira.
  - **Agentes:** `.claude/agents/` do projeto e global, inclusive em subpastas. Mostra `name`, descrição e `model`, marca o agente global encoberto por um do projeto de mesmo nome, e ativa, desativa, cria e exclui como as regras.
  - **MCP:** servidores locais, do projeto (`.mcp.json`), do usuário e da organização, com transporte, comando ou URL sem segredos aparentes, estado (ativo, pendente, recusado, desativado pelo `/mcp`, com erro) e prioridade entre escopos. Para servidores do projeto, aprova ou recusa no `.claude/settings.local.json`, cria e remove no `.mcp.json`. O `~/.claude.json` só é lido, nunca gravado.
- Comandos **Mostrar regras**, **Mostrar agentes** e **Mostrar servidores MCP**.

### Corrigido

- Os comandos **Mostrar skills** e **Mostrar conversas e mudanças**, pela paleta, só escondiam ou mostravam a view **Mudanças**: a view do launcher continuava na aba anterior. Agora ela também troca de aba.
- **Skills:** o nome da skill aparecia centralizado na linha e um nome longo não era cortado com reticências.

### Interno

- O frontmatter passou para `src/frontmatter.ts`, compartilhado por skills, regras e agentes; `parseFrontmatter` continua exportado por `skills.ts` com o mesmo comportamento.
- A troca de abas (contexto `claudeCodeLauncher.panel`) saiu de `skills-view.ts` para `catalog-view.ts`. A view **Mudanças** fica visível com o contexto ausente ou igual a `chats`.
- Contrato `multi-window` no macOS: o relatório passava, mas o runner mandava SIGTERM 500 ms depois, quando o VS Code ainda fechava sozinho (o driver executa `workbench.action.quit`), e o Electron abortava com SIGABRT. O runner agora espera até 10 s pela saída do próprio editor antes de encerrá-lo. Saídas por SIGABRT continuam reprovando. Teste em `host-runner.test.js` reproduz a falha com a espera antiga.
- 18 testes novos em `test/catalogs.test.js`, cobrindo leitura, escrita condicional, os formatos de `paths`, a ocultação de segredos e o controlador da view com o editor simulado.

## 1.0.0 — 2026-11-20

Primeira versão estável. Não há funcionalidade nova em relação à 0.13.1: esta versão fecha o que já existia, corrige os problemas encontrados na revisão e define o que passa a ser compatível dentro da série 1.x.

### Compromisso de compatibilidade (1.x)

Dentro da série 1.x, uma versão nova não remove nem muda o significado de:

- os IDs de comandos `claude-code-launcher.*` e os atalhos documentados;
- as configurações `claudeCodeLauncher.*`, seus valores aceitos e padrões;
- os formatos versionados em `.claude/launcher-changes/` (`review-state.v1.json`, `review-blobs/v1/`, `purge-state.v1.json`, `capture-diagnostics/v2/`, `log.jsonl`, `meta.json` e `status.json`). Uma versão 1.x lê os dados gravados por qualquer versão 1.x anterior. Quando um formato precisar mudar, a versão nova migra os dados e guarda backup em `review-migration-backups/`, e o CHANGELOG informa se o downgrade continua possível;
- a convenção `SKILL.md.disabled` usada para desativar skills.

Mudanças incompatíveis nesses pontos só entram numa versão 2.0.0. A aparência dos painéis, os textos das mensagens e os arquivos internos sem versão (`active/`, `pending/`, `completed/`, locks) não fazem parte do compromisso.

### Mudança de identificador: leia antes de atualizar

A extensão passou a se chamar **Launcher for Claude Code**, com o identificador `KauanDeveloper.launcher-for-claude-code`. O nome `claude-code-launcher` (e o nome de exibição "Claude Code Launcher") já pertence a outra extensão no Visual Studio Marketplace, sem relação com esta. O publisher também mudou, de `kauan` para `KauanDeveloper`. O editor trata a 1.0.0 como uma extensão **diferente** da 0.x:

- Desinstale a versão anterior antes de instalar a 1.0.0: `kauan.claude-code-launcher` (até a 0.13.0) ou `KauanDeveloper.claude-code-launcher` (pacote local da 0.13.1). Duas versões escrevendo no mesmo projeto não são suportadas.
- Os comandos, as configurações, o contêiner e a view mantêm os IDs `claude-code-launcher.*` e `claudeCodeLauncher.*`; só o nome exibido muda para **Launcher for Claude Code**, inclusive a categoria dos comandos na paleta.
- Os dados em `.claude/launcher-changes/`, os hooks e as configurações `claudeCodeLauncher.*` continuam valendo, porque não dependem do identificador. Um hook legado gravado no `globalStorage` do identificador antigo continua reconhecido como do launcher.
- Não passam para a 1.0.0, porque o editor os guarda por identificador: a pilha de **Desfazer a última recusa** e o registro das preferências de abertura definidas pela gestão de grupos. Antes de atualizar, conclua os desfazer pendentes e, se `claudeCodeLauncher.manageEditorGroups` estiver ligado, desligue-o na versão antiga, para ela restaurar suas preferências originais.

### Corrigido

- Os testes de host procuravam a extensão pelo identificador antigo e falhavam em todos os sistemas depois da troca de publisher. Agora leem o identificador do `package.json`.
- **Skills:** uma descrição com barra invertida gerava um `SKILL.md` com YAML inválido (por exemplo, `C:\temp` virava a sequência de escape `\t`). Barras invertidas, aspas e caracteres de controle agora são escapados ou substituídos.
- **Skills:** um `SKILL.md` salvo com BOM tinha o nome e a descrição ignorados.
- **Skills:** a pasta global ignorava `CLAUDE_CONFIG_DIR`, que a lista de conversas já respeitava. Com a variável definida, as skills globais passam a vir de `$CLAUDE_CONFIG_DIR/skills`.
- **Skills:** ativar ou desativar uma skill alterada fora do launcher mostrava um erro de sistema genérico. Agora explica o motivo. As skills do claude.ai também são recusadas na camada de disco, não só na interface.
- **Mudanças por conversa:** o painel podia esconder as mudanças da conversa em uso. Três casos foram reproduzidos com o código real:
  - A aba oficial mostra o título gerado antes de o transcript gravá-lo. Quando esse título curto coincidia com o de uma conversa antiga, o painel filtrava pela antiga e escondia a atual.
  - No chat da barra lateral, que não é aba, o foco ficava preso na última aba usada e as mudanças da lateral sumiam.
  - Títulos com mais de 25 caracteres, que a aba corta em 24 + "…", nunca eram reconhecidos, e o filtro ficava desligado sem aviso.

  Agora a conversa é comparada com todos os títulos que já teve, inclusive a primeira mensagem, levando em conta o corte da aba, e é reidentificada quando o transcript muda. Com o filtro ligado, só ficam ocultas as mudanças de conversas que outra aba aberta identificou. As pendentes sem dono continuam visíveis, com aviso, e sem nenhuma aba de chat o painel mostra tudo.
- **Mudanças por conversa:** com duas ou mais conversas de mesmo título, o painel escolhia a mais recente e escondia as mudanças das outras. Agora mostra as de todas e avisa no topo quantas conversas têm aquele título.
- **Conversas:** a marca de conversa aberta usava a mesma comparação exata de título e falhava em títulos cortados pela aba.
- O link do README para `docs/VERIFICACAO.md` apontava para um arquivo ignorado pelo Git, que não chegava ao repositório. O arquivo passa a ser versionado; o resto de `docs/` continua local.

### Adicionado

- Verificação em Linux registrada em `docs/VERIFICACAO.md`: teste de host no VS Code 1.147.0 e no Cursor 3.30.14, e contratos `multi-window`, `lifecycle` e `official` (Claude Code 2.1.329).
- Workflow de release (`.github/workflows/release.yml`): ao enviar uma tag `vX.Y.Z`, confere se a tag bate com o `package.json` e o CHANGELOG, repete as validações e o teste de host, gera e verifica o VSIX e o publica no Visual Studio Marketplace e no Open VSX (quando os segredos `VSCE_PAT` e `OVSX_PAT` existem) e numa release do GitHub.
- Manifesto com `homepage`, `bugs` e `galleryBanner` para a página do Marketplace.

### Interno

- Testes de skills ampliados de 1 para 15, cobrindo o controlador da view com o editor simulado: ids que não vieram da listagem são ignorados, skills do claude.ai não são alternadas nem excluídas, excluir exige confirmação e usa a lixeira, criar respeita o escopo e nunca sobrescreve.
- Os testes de host no Windows falhavam depois de aprovados: o runner encerra só o processo principal do editor, e os processos auxiliares do Electron mantinham o diretório temporário travado (`EBUSY`). A remoção agora tenta de novo com espera crescente e, se o diretório continuar travado, avisa qual pasta ficou sem alterar o resultado do teste.
- Teste do controlador real para o hook legado no `globalStorage` do identificador antigo; sem a correção, **Ativar registro** ficava bloqueado com `ambiguousHookOwnership`.
- Teste de ponta a ponta do filtro por conversa (`test/chat-scope.test.js`): `extension.js` e `ChangesController` reais, com abas e transcripts simulados conforme o comportamento da extensão oficial 2.1.329.
- A associação entre aba e conversa saiu de `extension.ts` para `matchChatSessions` em `logic.ts`, com testes próprios, e o aviso do painel ganhou teste de interface.

## 0.13.1 — 2026-11-20

### Alterado

- Novo ícone: balão de chat na cor terracota com o prompt `>_` e uma faísca, em versão colorida (marketplace) e monocromática (barra lateral).
- A categoria da extensão passou a incluir **AI**.
- O README ganhou um resumo e um passo a passo no início. Os detalhes de verificação foram para `docs/VERIFICACAO.md`.
- Constantes e utilitários independentes do controlador de mudanças foram movidos para `changes-support.ts`, sem alteração de comportamento.

## 0.13.0 — 2026-11-20

### Adicionado

- O painel **Mudanças** agora mostra só os arquivos da conversa em foco. Ao trocar de conversa, a lista acompanha. Um aviso no topo indica qual conversa está sendo mostrada, e **Ver todas** mostra também as de outras conversas. Sem conversa identificada (por exemplo, uma conversa nova ainda sem mensagens), o painel mostra tudo.

## 0.12.5 — 2026-11-20

As versões intermediárias 0.12.x, como a 0.12.1 do commit da view de skills, não foram distribuídas; o resultado está consolidado nesta entrada.

### Adicionado

- Lista de skills no painel do launcher, alternando com Conversas e Mudanças por uma barra de abas no topo do painel, com busca e filtros **Projeto**, **Global** e **claude.ai**. Permite abrir o `SKILL.md`, ativar ou desativar, criar e excluir (para a lixeira) skills do projeto e globais. As skills sincronizadas do claude.ai são somente leitura.

### Alterado

- A view do launcher passou a se chamar **Claude Code Launcher** e a view separada de skills deixou de existir. Os comandos **Mostrar skills** e **Mostrar conversas e mudanças** alternam as abas; **Mudanças** fica oculta na aba Skills. O comando **Abrir lista de skills** foi removido.

## 0.11.0 — 2026-11-19

### Corrigido

- A captura parava depois de cerca de dez mil edições: cada edição deixava um marcador em `completed/` que nada removia, até a pasta passar do orçamento de inventário do hook. A janela dona da revisão agora recolhe marcadores e preparações com mais de 24 horas e as cópias de `review-blobs/v1/` sem referência, ao abrir, a cada seis horas e em **Limpar histórico revisado**.
- Um hook interrompido no meio da execução deixava um registro em `active/` que bloqueava para sempre a retenção, **Limpar histórico revisado** e **Apagar todos os dados locais de revisão**. A manutenção agora remove registros comprovadamente órfãos.
- Ao fechar ou recarregar a janela, a extensão espera a liberação da posse da revisão. Antes, a próxima janela podia abrir a revisão só para leitura.
- Desfazer a recusa de um arquivo criado pelo Claude o recriava com permissão `0600`. O arquivo agora nasce com a permissão padrão do sistema.
- Mensagens ao usuário mostravam códigos internos, como `execArgumentsNotConfirmed`. Agora explicam o motivo.
- **Apagar todos os dados locais de revisão** e **Recuperar revisão bloqueada** tratavam pastas de providers virtuais como caminhos de disco.

### Alterado

- Aceitar e recusar bloqueiam menos o editor: o estado da revisão deixou de reler todas as cópias de conteúdo a cada gravação e de regravar o estado quando nada mudou.
- O script do hook copiado para o projeto é conferido a cada atualização do painel e restaurado quando difere do distribuído pela extensão.
- O painel avisa quando o registro está configurado e o comando `node` não é encontrado no `PATH`.
- `claudeCodeLauncher.hookExecutionMode` passou a ser uma opção da máquina; o `settings.json` de um projeto não a altera mais.
- No macOS, os atalhos de navegação entre trechos passaram a `Ctrl+Alt+]` e `Ctrl+Alt+[`, porque `Option+]` e `Option+[` digitam caracteres.
- O manifesto declara suporte limitado a workspaces virtuais: revisão e registro exigem pastas no disco local.
- O painel é republicado uma vez por rajada de digitação em um arquivo sob revisão.
- Uma janela que encontra a posse da revisão deixada por um processo que não existe mais oferece **Recuperar revisão**, em vez de depender de o usuário achar o comando. A posse continua não sendo assumida sozinha.
- Os padrões de `claudeCodeLauncher.historyExcludedPatterns` definidos no `settings.json` de um projeto passam a somar-se aos do usuário; não os substituem mais.
- O contêiner da barra de atividades chama-se **Claude Code Launcher** e a view de conversas, **Conversas**, para não se confundirem com a extensão oficial. A extensão ganhou ícone de listagem e a descrição informa que é independente da Anthropic.

### Interno

- O código passou a usar os tipos do Node (`@types/node`) no lugar de `require` sem tipo, o que revelou três caminhos possivelmente indefinidos, agora tratados.
- ESLint com regras de correção (promessas soltas, igualdade estrita, `switch` exaustivo) entrou no projeto e na CI.
- `noUnusedLocals`, `noImplicitReturns` e `noFallthroughCasesInSwitch` ligados; código morto removido.
- A apresentação das mudanças saiu de `changes.ts` para `changes-view.ts`, sem dependência do editor.

## 0.10.0

- Resultados de revisão por arquivo, contratos de privacidade e de recuperação.

## 0.9.0

- Diagnóstico de captura e teste de integração do VSIX instalado.

## 0.8.0

- Correção da captura de mudanças no Windows e nova interface do painel.

## 0.7.0

- Histórico em blobs, revisão compartilhada entre editores e suporte a várias pastas.

## 0.6.0

- Revisão de mudanças com pendentes, desfazer, navegação e testes.
