# Launcher for Claude Code & Codex

Extensão do VS Code/Cursor (mínimo 1.94.0) que abre conversas do Claude Code e revisa as mudanças feitas por ele. Comportamento, testes de host e publicação: `docs/REFERENCIA.md`. Leia a seção do assunto antes de mudar o comportamento.

## Comandos

```sh
npm run typecheck      # src/, hooks/ e media/
npm run lint
npm test               # compila e roda test/*.test.js
npm run test:package   # monta VSIX reais; rode ao mexer em build, manifesto ou arquivos da raiz
```

- Um teste só: `npm run compile && node --test test/<nome>.test.js`. Os testes carregam `out/`, não `src/`: sem compilar, testam código antigo.
- `out/` (tsc, para os testes) e `dist/` (esbuild, para o pacote) são gerados. Não edite.

## Onde fica cada coisa

- `src/`: a extensão, em TypeScript.
- `hooks/record-change.js`: roda fora do editor, a cada edição do Claude, com o Node do usuário. Só módulos nativos do Node, sem importar `src/`. Nunca aprova ferramenta nem executa código do projeto.
- `media/`: páginas das views, em JavaScript de navegador, enviadas sem compilação.

## Regras

- **Textos da interface:** o português fica no código e é a chave. Use `t('…')` ao mostrar, `m('…')` em tabelas montadas no carregamento do módulo e `plural()` para contagens. Frase nova ou alterada exige atualizar `l10n/en.json`; confira com `node scripts/l10n-check.cjs`. Textos do manifesto ficam em `package.nls.json` e `package.nls.pt-br.json`.
- **Documentação em dois idiomas:** ao mudar um, mude o par. `README.md`/`README.pt-BR.md`, `CHANGELOG.md`/`CHANGELOG.pt-BR.md`, `docs/REFERENCE.md`/`docs/REFERENCIA.md`, `docs/VERIFICATION.md`/`docs/VERIFICACAO.md`.
- **Links em `README.md` e `CHANGELOG.md`:** sempre absolutos. O `vsce` reescreve os relativos e o `verify:package` falha.
- **Arquivo novo na raiz** que não faz parte da extensão precisa entrar no `.vscodeignore`, senão o `verify:package` recusa o pacote.
- **Arquivos do usuário:** nunca apague em definitivo; vão para a lixeira e, sem lixeira, a operação para e diz o motivo. Exclusão definitiva só para os dados da própria extensão (histórico, cópias, temporários). Na dúvida sobre o conteúdo anterior, bloqueie a reversão em vez de sobrescrever.
- **Estado da revisão:** grave com `writeOwnedFile` (`src/owned-file.ts`), que detecta mudança concorrente e troca o arquivo de forma atômica.
- **Git:** o resto de `docs/` é planejamento local e ignorado; não use `git add -f docs/`. Mensagens de commit em inglês, no formato `feat:`, `fix(escopo):`.
- **Publicação:** enviar uma tag `vX.Y.Z` publica nos marketplaces. Só crie ou envie tags a pedido explícito.
