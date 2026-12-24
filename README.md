# Los MANGOS Racing · Relay 0.6.0 (protocolo 0.6)

O servidor aceita até oito pilotos por sala e usa uma única porta HTTP e WebSocket. Os códigos são temporários. Reiniciar o serviço encerra as salas.

O jogo já usa `wss://los-mangos-relay.onrender.com` no PC e no Android. O serviço precisa estar na mesma versão do protocolo que o jogo. Se aparecer “Relay incompatível”, atualize o serviço antes de criar a sala. As instruções abaixo são para quem quer executar seu próprio relay ou testar localmente. Use **Multiplayer Online → Avançado → Restaurar padrão** para voltar ao servidor do jogo.

## Rodar no PC

Instale Node.js 20 ou superior com npm. Na raiz do projeto, execute

```sh
cd server
npm ci
npm test
npm start
```

No PowerShell com scripts bloqueados, use `npm.cmd` no lugar de `npm`. Verifique [a saúde do servidor local](http://127.0.0.1:8080/health). A resposta contém `ok` e o número de salas. O serviço escuta em `0.0.0.0` por padrão e usa `PORT` ou 8080. Para restringir um teste ao PC, defina `HOST=127.0.0.1`.

- **No próprio PC**, use `ws://127.0.0.1:8080` em **Multiplayer Online → Avançado → Servidor**.
- **Na mesma rede Wi-Fi**, use o IPv4 do PC mostrado por `ipconfig`, por exemplo `ws://192.168.1.20:8080`. Permita a porta TCP do relay apenas na rede privada desejada. O endereço 127.0.0.1 no celular aponta para o próprio celular.
- **Em redes diferentes ou 4G/5G**, use a mesma URL pública `wss://` nos dois aparelhos. Deixe a terminação TLS com o provedor e use o endereço público sem `/health`. O preset Android na raiz habilita INTERNET.

A primeira pessoa cria a sala e compartilha o código de quatro letras. As outras escolhem Entrar na sala. O anfitrião pode ligar ou desligar os bots. O anfitrião escolhe a pista e a regra de pilotos. A sala permite repetidos por padrão. Desligar essa opção exige escolhas distintas entre os nove pilotos e mantém o limite de oito vagas. Os bots respeitam o limite exibido. O cliente mede o tempo de ida e volta e usa o relógio do relay para a largada. O jogo mantém uma única tentativa de conexão por vez e tenta novamente em caso de falha até o limite total de 75 segundos. Depois de uma queda, entre novamente pelo menu. Uma corrida em andamento não aceita novos participantes.

## Publicar com o plano gratuito

Envie apenas o conteúdo desta pasta, incluindo `package-lock.json`, para um repositório próprio ou configure a pasta de trabalho como `server` se conectar o repositório do jogo. Não envie `node_modules`. Use **uma instância** e mantenha a mesma versão do protocolo em todos os clientes. As salas ficam na memória de um processo. Não configure HOST como localhost na nuvem.

### Render

1. No painel, crie um **Web Service**, conecte o repositório e escolha Node.
2. Use `npm ci` para o build e `npm start` para a inicialização. Deixe o Render definir PORT. Configure `/health` como caminho de verificação.
3. Selecione **Free**, publique e verifique `https://seu-servico.onrender.com/health`. No jogo use `wss://seu-servico.onrender.com`.

O serviço gratuito pode hibernar após inatividade. O jogo aguarda a ativação ao criar ou entrar em uma sala. Consulte as [condições do Render Free](https://render.com/docs/free) e o [guia de WebSocket do Render](https://render.com/docs/websocket).

### Koyeb

1. Crie um **Web Service** a partir do repositório Git. Selecione o buildpack Node.js e o comando de execução `npm start`.
2. Selecione a instância **Free** em uma região disponível. Configure PORT como `8080`, exponha a porta HTTP 8080 na rota `/` e use `/health` na verificação HTTP.
3. Após a publicação, teste `https://seu-dominio.koyeb.app/health`. Cole o domínio que recebeu no jogo com o prefixo `wss://`.

Confira a [disponibilidade e os limites da instância gratuita da Koyeb](https://www.koyeb.com/docs/reference/instances#free-instances) antes de publicar. Estes planos servem para testes e podem sofrer interrupções.

## Validar usando apenas uma janela 3D

`npm test` inicia um relay efêmero em loopback, verifica saúde, criação, limites, escolha, comandos exclusivos do anfitrião, isolamento, mensagens de corrida, resultados, revanche e limpeza. Encerra os sockets ao sair.

Para o teste integrado local, escolha `ws://127.0.0.1:8080` em **Avançado → Servidor**, mantenha o relay de `npm start` aberto e use outro terminal nesta pasta. Abra somente uma partida pelo Godot AI MCP, a 1280×720, com V-Sync, 60 FPS e qualidade Baixo.

- Para testar como anfitrião, crie a sala no jogo e rode `npm run fake -- MANG`, substituindo MANG pelo código real. Luna escolhe Yank, acompanha o piloto na reta e solicita o poder recebido. Confira largada, nomes, snapshots e bots.
- Para testar como convidado, rode `npm run fake -- --host` e entre no código mostrado pelo Node. Luna desliga os bots e inicia após 16 s. O script simula um voo, concede um item e encerra a sala para verificar o aviso de desconexão.

O cliente de teste usa a variável RELAY ou o endereço local padrão. É uma simulação curta da reta, sem física própria. Pare o jogo pelo MCP e encerre os terminais com Ctrl+C assim que terminar. O servidor não possui contas ou proteção contra trapaças de movimento. O código da sala permite acesso a quem o conhecer.

## Atualização para o protocolo 0.6

O relay lê o índice, o nome e a habilidade de cada recurso em `../data/racers/`. Na distribuição independente, usa `roster.json`. Após mudar o elenco, execute `node catalog.js` dentro de `server/` no projeto completo e depois `npm test`. Inclua o manifesto e `catalog.js` na publicação.

O cliente envia `protocol` com o texto `0.6` em `create_room` e `join_room`. As respostas `room` e `start` confirmam a versão. As mensagens `room` incluem `roster_size`, `allow_duplicates` e `track_id`. Somente o anfitrião pode alterar a regra de pilotos ou enviar `track`. A mensagem `start` confirma `lua_europa`, `cidade_alagada` ou `andares_isaac` para toda a sala. Ao desativar repetidos, a primeira escolha é mantida e as cópias recebem pilotos livres. Na descida, o anfitrião envia `sector` por piloto em ordem (2 e 3) e só então `finish`. O Relay descarta repetições.

O cliente 0.6.0 envia 20 amostras por segundo no passo de física e inclui `sent_at` no relógio do relay. O relay usa o horário de recebimento quando o carimbo está fora da janela aceita. O cliente interpola os karts remotos 100 ms no passado e limita a extrapolação a 160 ms com amortecimento. O servidor aceita quadros antigos de 16 e 17 campos. A sala anuncia `motion_v2` para receber também quadros de 20 campos com manobra, vácuo e ultra-turbo.

Clientes 0.6.0 enviam `series_v1: true` ao criar ou entrar na sala. A sala criada com essa opção exige o mesmo suporte dos convidados. O anfitrião envia `series` com `cc` (50, 100 ou 150) e `cup` (booleano). Em Corrida Única a pista continua selecionável. Na Copa as três etapas seguem a ordem fixa de `catalog.js`.

O campo `kit` traz os índices de neon, rastro, pintura, buzina e acerto do jogador. O Relay valida os índices, inclui o equipamento em `room` e `start` e escolhe o som de `horn` pelo equipamento. O anfitrião distribui as coletas e perdas em `fruit` e envia `times` e `stats` em `results`. Cada linha de estatísticas contém ID, mangas, segundos de drift, manobras, impactos recebidos, taxas/EMP, acertos, velocidade máxima em m/s e segundos de vácuo. O rastro 5 e a buzina 4 são prêmios da fuga das Kies. Compras, desafios, fantasmas e saldo ficam no dispositivo.

Na Copa o Relay soma 15/12/10/8/6/4/2/1 pontos e informa `scores` em pares de ID e pontos. `stage` vai de 0 a 2. O pódio dura até 15 segundos. O anfitrião pode antecipar a etapa seguinte com `next_heat` ou o retorno com `return_lobby`. Se ele sair durante o pódio, o próximo jogador assume a sala. O código, os jogadores, as escolhas e as regras persistem. A próxima largada incrementa `round` para descartar mensagens atrasadas.

Só o anfitrião envia os bots e decide o resultado dos itens. Um convidado pede a ativação com `use`. A mensagem `power` traz o alvo e a chave do míssil ou o saldo do turbo triplo. Os eventos `effect` resolvem impacto, bloqueio, erro de alvo, EMP e Taxxad. O evento `slick` cria a poça com uma pose e a remove pela chave. O consumo do escudo é sincronizado separadamente, mesmo em caso de óleo.

O evento `power` identifica a Onda Sonora e envia o número de campo da Fenda Temporal. O impacto da Fenda usa o efeito `temporal`. Cheddar, armadilha e bomba carregam posição, normal do solo e trajetória. Ímã e relâmpago carregam os alvos. O anfitrião resolve os impactos e o fim antecipado das armadilhas e bombas via `effect` e `field_end`.

Para repetir a verificação sem processos simultâneos, rode `npm test` e aguarde o encerramento. No projeto completo, a variável de ambiente `MANGOS_RECORD=1` ativa também a gravação de `tests/relay_05.json`. O código da sala e o horário de largada são normalizados. Depois execute a cena `res://tests/arcade_06a.tscn` no Godot AI MCP. A cena reproduz a comunicação gravada, testa a pista e encerra a partida.
