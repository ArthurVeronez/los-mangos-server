const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const WebSocket = require('ws')
const { createRelay } = require('./index')

async function fixture(t, options) {
  const server = createRelay(options).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = '127.0.0.1:' + server.address().port
  const sockets = []
  t.after(() => {
    for (const p of sockets) p.terminate()
    server.close()
  })
  const health = () => fetch('http://' + address + '/health').then(res => res.json())
  assert.deepEqual(await health(), { ok: true, protocol: '0.6', rooms: 0 })
  async function connect(nick) {
    const p = new WebSocket('ws://' + address)
    sockets.push(p)
    const queue = []
    p.on('message', data => queue.push(JSON.parse(data)))
    p.read = async type => {
      while (!queue.length) await once(p, 'message')
      const msg = queue.shift()
      assert.equal(msg.type, type)
      return msg
    }
    p.write = (type, attrs = {}) => p.send(JSON.stringify({ type, protocol: '0.6', nick, ...attrs }))
    await once(p, 'open')
    return p
  }
  return { connect, health }
}

test('sala, limites, autoridade, snapshots, revanche e desconexão', { timeout: 6000 }, async t => {
  const { connect, health } = await fixture(t)
  const [a, b, c, d, e, ...more] = await Promise.all(['Sol', 'Lua', 'C', 'D', 'E', 'R', 'S', 'T', 'U'].map(connect))
  b.write('join_room', { code: 'FAKE' })
  assert.match((await b.read('error')).message, /encontrada/)
  a.write('create_room')
  const { code, self } = await a.read('room')
  assert.match(code, /^[A-Z]{4}$/)
  b.write('join_room', { code })
  assert.equal((await b.read('room')).host, self)
  assert.equal((await a.read('room')).players.length, 2)
  b.write('choose', { racer: 2 })
  assert.equal((await a.read('room')).players[1].racer, 2)
  const other = (await b.read('room')).self
  for (const peer of [c, d, ...more]) {
    peer.write('join_room', { code })
    await a.read('room')
    await b.read('room')
  }
  e.write('join_room', { code })
  assert.match((await e.read('error')).message, /cheia/)
  for (const peer of [c, d, ...more]) {
    peer.close()
    await a.read('room')
    await b.read('room')
  }
  b.write('start')
  b.write('ping', { time: 100 })
  assert.equal((await b.read('pong')).time, 100)
  a.write('start')
  const { grid, at, round } = await b.read('start')
  assert.equal(grid.length, 8)
  assert.equal((await a.read('start')).at, at)
  e.write('join_room', { code })
  assert.match((await e.read('error')).message, /começou/)
  e.write('create_room')
  await e.read('room')
  const frame = [3, 0, -7, 0, 20, 0.5, 1, 0.4, 7, 'flight', 3, 0, 2, 1, 0, 1]
  b.write('results', { round, times: [] })
  b.write('snapshot', { round, id: self, frame, bots: [[-1, frame]] })
  const msg = await a.read('snapshot')
  assert.deepEqual(msg.frame, frame)
  assert.equal(msg.id, other)
  assert.deepEqual(msg.bots, [])
  const bots = grid.filter(g => g.id < 0).map(g => [g.id, frame])
  a.write('snapshot', { round, frame, bots })
  assert.deepEqual((await b.read('snapshot')).bots, bots)
  assert.equal(bots.length, 6)
  assert.equal(new Set(grid.map(g => g.racer)).size, 8)
  e.write('ping', { time: 10 })
  await e.read('pong')
  a.write('cube', { round, id: other, slot: 0, item: 'flight' })
  assert.equal((await b.read('cube')).item, 'flight')
  b.write('use', { round })
  assert.equal((await a.read('use')).id, other)
  a.write('power', { round, id: other, item: 'flight' })
  await b.read('power')
  a.write('results', { round, times: [[self, 90, 2000], [other, 92, 2000]] })
  await b.read('results')
  a.write('return_lobby', { round })
  await a.read('room')
  await b.read('room')
  a.write('fill', { fill: false })
  await a.read('room')
  await b.read('room')
  a.write('start')
  assert.equal((await a.read('start')).grid.length, 2)
  await b.read('start')
  b.close()
  assert.equal((await a.read('left')).id, other)
  a.close()
  await once(a, 'close')
  // A TCP close can reach the client one event-loop turn before the server.
  for (let i = 0; i < 20 && (await health()).rooms !== 1; i++)
    await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal((await health()).rooms, 1)
  const f = await connect('F')
  e.write('choose', { racer: 1 })
  f.write('join_room', { code: (await e.read('room')).code })
  await f.read('room')
  e.close()
  await f.read('closed')
  assert.equal((await health()).rooms, 0)
})

test('oito humanos, escolhas exclusivas, bots e poderes de 0.6', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const peers = await Promise.all(Array.from({ length: 8 }, (_, i) => connect('P' + i)))
  const [host, guest] = peers
  let count = 1
  const all = type => Promise.all(peers.slice(0, count).map(p => p.read(type)))
  host.write('create_room', { racer: 5 })
  const { code, self, allow_duplicates } = await host.read('room')
  assert.equal(allow_duplicates, true)
  guest.write('join_room', { code, racer: 5 })
  count++
  const [room, joined] = await all('room')
  assert.deepEqual(room.players.map(g => g.racer), [5, 5])
  guest.write('allow_duplicates', { allow_duplicates: false })
  guest.write('ping', { time: 7 })
  await guest.read('pong')
  host.write('allow_duplicates', { allow_duplicates: false })
  const [exclusive] = await all('room')
  assert.equal(exclusive.allow_duplicates, false)
  assert.notEqual(exclusive.players[0].racer, exclusive.players[1].racer)
  await host.read('notice')
  await guest.read('notice')
  guest.write('choose', { racer: 4 })
  await all('room')
  host.write('allow_duplicates', { allow_duplicates: false })
  assert.ok((await all('room')).every(m => !m.allow_duplicates))
  guest.write('choose', { racer: 5 })
  assert.match((await guest.read('notice')).message, /escolhido/)
  host.write('start')
  const [start] = await all('start')
  assert.equal(start.grid.length, 8)
  assert.equal(new Set(start.grid.map(g => g.racer)).size, 8)
  host.write('results', { round: start.round, times: start.grid.map(g => [g.id, 99, 3800]) })
  await guest.read('results')
  host.write('return_lobby', { round: start.round })
  await all('room')
  for (let i = 2; i < 8; i++) {
    peers[i].write('join_room', { code, racer: 4 })
    count++
    const [lobby] = await all('room')
    assert.equal(new Set(lobby.players.map(g => g.racer)).size, count)
    await peers[i].read('notice')
  }
  const ninth = await connect('P8')
  ninth.write('join_room', { code })
  assert.match((await ninth.read('error')).message, /cheia/)
  host.write('allow_duplicates', { allow_duplicates: true })
  assert.ok((await all('room')).every(m => m.allow_duplicates))
  host.write('start')
  const [{ grid, round }] = await all('start')
  assert.equal(grid.length, 8)
  assert.ok(grid.every(g => g.id > 0))
  const others = type => Promise.all(peers.slice(1).map(p => p.read(type)))
  const pose = [0, .03, -11, 0, 1, 0]
  guest.write('slick', { round, key: 1, pose, id: joined.self })
  guest.write('power', { round, id: self, item: 'tax' })
  guest.write('use', { round })
  assert.equal((await host.read('use')).id, joined.self)
  for (const item of ['tax', 'sugar', 'oil']) {
    host.write('power', { round, id: self, item })
    assert.ok((await others('power')).every(m => m.item === item))
    const frame = [0, 0, 0, 0, 63, 0, 0, 0, 8, item, 4, 0, 0, 1, 0, 1]
    host.write('snapshot', { round, frame })
    assert.ok((await others('snapshot')).every(m => m.frame[9] === item))
  }
  host.write('slick', { round: start.round, key: 7, id: joined.self, pose })
  host.write('slick', { round, key: 1, pose, id: joined.self })
  assert.ok((await others('slick')).every(m => m.key === 1 && m.pose[2] === -11))
  host.write('slick', { round, key: 1, id: self })
  assert.ok((await others('slick')).every(m => m.id === self && !m.pose))
  host.write('slick', { round, key: 1, id: self }) // cannot hit twice
  host.write('slick', { round, key: 2, pose, id: joined.self })
  await others('slick')
  host.write('slick', { round, key: 2, id: 0 })
  assert.ok((await others('slick')).every(m => m.id === 0))
  const times = grid.map((g, i) => [g.id, 80 + i, 3770])
  host.write('results', { round, times })
  for (const msg of await others('results')) assert.deepEqual(msg.times, times)
})

test('catálogo distribuído corresponde aos RacerData', () => {
  const { racers, tracks, protocol } = require('./catalog')
  assert.deepEqual({ protocol, tracks, racers }, require('./roster.json'))
  assert.equal(racers.length, 14)
  assert.deepEqual(racers.map(r => r.power), ['giant','gas','flight','sugar','oil','tax','sonic','cheddar','rift','tiago_boost','belly_ache','slap_glove','arcane_glide','sprint_burst'])
  assert.deepEqual(tracks, ['lua_europa', 'cidade_alagada', 'andares_isaac', 'mega_shopping', 'templo_dos_mangos', 'expresso_das_nuvens'])
  assert.equal(protocol, '0.6')
})

test('seleção dos dois lados, troca de pista, disparos e defesa', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const replay = { picks: [], tracks: [], powers: [] }
  const host = await connect('Ana')
  const guest = await connect('Lu')
  host.write('create_room')
  const { code, self, track_id } = await host.read('room')
  assert.equal(track_id, 'lua_europa')
  guest.write('join_room', { code, racer: 3 })
  replay.guest = await guest.read('room')
  const other = replay.guest.self
  replay.host = await host.read('room')
  const peers = [host, guest]
  for (const [index, p] of peers.entries()) {
    for (let racer = 0; racer < 9; racer++) {
      p.write('choose', { racer })
      for (const listener of peers) {
        const packet = await listener.read('room')
        assert.equal(packet.players[index].racer, racer)
        if (listener === p) replay.picks.push(packet)
      }
    }
  }
  host.write('allow_duplicates', { allow_duplicates: false })
  replay.lock = await host.read('room')
  replay.lockGuest = await guest.read('room')
  await guest.read('notice')
  await host.read('notice')
  host.write('allow_duplicates', { allow_duplicates: true })
  replay.unlock = await host.read('room')
  await guest.read('room')
  guest.write('track', { track_id: 'cidade_alagada' })
  guest.write('ping', { time: 7 })
  await guest.read('pong')
  host.write('track', { track_id: 'inexistente' })
  for (const id of ['cidade_alagada', 'andares_isaac', 'lua_europa', 'cidade_alagada']) {
    host.write('track', { track_id: id })
    const pair = await Promise.all(peers.map(listener => listener.read('room')))
    for (const packet of pair) assert.equal(packet.track_id, id)
    replay.tracks.push(pair)
  }
  host.write('start')
  replay.start = await host.read('start')
  const { round, grid } = replay.start
  assert.equal((await guest.read('start')).track_id, 'cidade_alagada')
  assert.equal(grid.length, 8)
  guest.write('effect', { round, id: self, kind: 'impact', key: 1 })
  guest.write('use', { round })
  assert.equal((await host.read('use')).id, other)
  const relay = async (type, attrs) => {
    host.write(type, { round, ...attrs })
    const received = await guest.read(type)
    assert.deepEqual(received, { type, ...attrs })
    replay.powers.push(received)
  }
  for (const item of ['missile','emp','shield','triple'])
    await relay('cube', { id: other, slot: 47, item })
  await relay('power', { id: self, item: 'shield' })
  await relay('power', { id: other, item: 'missile', key: 1, target: self })
  await relay('effect', { id: self, kind: 'block', key: 1 })
  await relay('effect', { id: -1, kind: 'impact', key: 2 })
  await relay('effect', { id: 0, kind: 'miss', key: 3 })
  await relay('power', { id: self, item: 'emp' })
  await relay('effect', { id: other, kind: 'emp', x: 0.5, z: -0.8 })
  await relay('effect', { id: -2, kind: 'tax' })
  for (const charges of [2, 1, 0]) await relay('power', { id: other, item: 'triple', charges })
  const frame = [3, .4, -78, 0, 47, .4, 1, .8, 78, 'triple', .1, .5, 0, 1, 0, 0, .55]
  host.write('snapshot', { round, frame })
  assert.deepEqual((await guest.read('snapshot')).frame, frame)
  if (process.env.MANGOS_RECORD === '1') {
    const fs = require('node:fs')
    const path = require('node:path')
    const data = JSON.stringify(replay, (k, v) => k === 'at' ? 0 : k === 'code' ? 'MNGO' : v)
    fs.writeFileSync(path.resolve(__dirname, '../tests/relay_05.json'), data + '\n')
  }
})

test('protocolo 0.6, Isaac, poderes, campos, setores e chegada em ordem', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const host = await connect('Jo')
  const guest = await connect('Ana')
  host.write('create_room', { protocol: '0.5' })
  assert.match((await host.read('error')).message, /incompatível/)
  host.write('create_room', { racer: 8, track_id: 'andares_isaac' })
  const { code, self: id, protocol, roster_size } = await host.read('room')
  assert.equal(protocol, '0.6')
  assert.equal(roster_size, 14)
  guest.write('join_room', { code, protocol: '0.5' })
  await guest.read('error')
  guest.write('join_room', { code, racer: 7 })
  await host.read('room')
  const { self: other } = await guest.read('room')
  host.write('start')
  const { round, grid } = await host.read('start')
  const start = await guest.read('start')
  assert.equal(start.track_id, 'andares_isaac')
  assert.equal(start.protocol, '0.6')
  assert.equal(grid.length, 8)
  const verify = async (type, attrs) => {
    host.write(type, { round, ...attrs })
    const message = await guest.read(type)
    if (type === 'results') {
      assert.equal(message.round, round)
      assert.ok(message.return_at > Date.now() && message.return_at <= Date.now() + 15000)
      assert.deepEqual(message.times, attrs.times)
    } else assert.deepEqual(message, { type, ...attrs })
  }
  const point = [1, -42, 5]
  const pose = [...point, 0, 1, 0]
  const route = [912, 1, 908, 1]
  guest.write('sector', { round, id, sector: 2 })
  guest.write('finish', { round, id, seconds: 1 })
  guest.write('use', { round })
  await host.read('use')
  host.write('sector', { round, id, sector: 3 })
  host.write('finish', { round, id, seconds: 2 })
  host.write('power', { round, id, item: 'cheddar', field: 1, pose: [0], route })
  host.write('power', { round, id, item: 'magnet', field: 1, targets: [id] })
  await verify('power', { id, item: 'sonic' })
  await verify('power', { id, item: 'rift', field: 1 })
  await verify('sector', { id, sector: 2 })
  host.write('sector', { round, id, sector: 2 })
  let field = 1
  for (const item of ['cheddar', 'trap', 'bomb']) {
    await verify('cube', { id: other, slot: 69, item })
    await verify('power', { id: other, item, field: ++field, pose, route })
    if (item !== 'cheddar') {
      await verify('field_end', { field, point })
      host.write('field_end', { round, field, point })
    }
  }
  await verify('power', { id, field: ++field, item: 'magnet', targets: [other] })
  await verify('power', { id, field: ++field, item: 'lightning', targets: [other, -1, -2] })
  for (const kind of ['drain','trap','shock','sticky','block'])
    await verify('effect', { id, kind })
  for (const kind of ['blast','sonic'])
    await verify('effect', { id, kind, x: 0, z: 1 })
  await verify('effect', { id, kind: 'draft_boost', amount: 5 })
  await verify('sector', { id, sector: 3 })
  await verify('finish', { id, seconds: 68.5 })
  host.write('finish', { round, id, seconds: 70 })
  await verify('results', { times: grid.map((g, i) => [g.id, 68.5 + i, 2290]) })
})

test('pódio persistente, troca de pista e nova rodada sem pacotes antigos', { timeout: 5000 }, async t => {
  const { connect } = await fixture(t, { podiumMs: 120 })
  const a = await connect('Sol')
  const b = await connect('Lua')
  a.write('create_room', { racer: 8 })
  const { code, self } = await a.read('room')
  b.write('join_room', { code, racer: 7 })
  const both = type => Promise.all([a.read(type), b.read(type)])
  const peers = await both('room')
  const guest = peers[1].self
  a.write('allow_duplicates', { allow_duplicates: false })
  await both('room')
  a.write('fill', { fill: false })
  await both('room')
  a.write('start')
  const [{ round }] = await both('start')
  const frame = [6, 0, 9, 0, 22, .2, 1, 2.7, 8, 'rift', .1, .5, 0, 1, 0, 0, .55, .25, 1, .65]
  const sent_at = Date.now() - 35
  b.write('snapshot', { round, frame, sent_at })
  const sample = await a.read('snapshot')
  assert.equal(sample.time, sent_at)
  assert.deepEqual(sample.frame, frame)
  a.write('effect', { round, id: guest, kind: 'temporal', x: 1, z: 0 })
  assert.equal((await b.read('effect')).kind, 'temporal')
  a.write('results', { round, times: [[self, 80, 3800], [guest, 84, 3800]] })
  assert.ok((await b.read('results')).return_at > 0)
  for (const lobby of await both('room')) {
    assert.equal(lobby.code, code)
    assert.equal(lobby.host, self)
    assert.deepEqual(lobby.players, peers[0].players)
    assert.equal(lobby.fill, false)
    assert.equal(lobby.allow_duplicates, false)
  }
  b.write('choose', { racer: 6 })
  assert.equal((await both('room'))[0].players[1].racer, 6)
  a.write('track', { track_id: 'andares_isaac' })
  await both('room')
  a.write('start')
  const [next] = await both('start')
  assert.equal(next.round, round + 1)
  assert.equal(next.track_id, 'andares_isaac')
  assert.equal(next.grid.length, 2)
  a.write('snapshot', { round, frame })
  a.write('return_lobby', { round })
  a.write('results', { round: next.round, times: [[self, 60, 2230], [guest, 65, 2230]] })
  await b.read('results')
  a.write('leave')
  const promoted = await b.read('room')
  assert.equal(promoted.host, guest)
  assert.equal(promoted.code, code)
  assert.equal(promoted.players.length, 1)
})

test('0.6C | categoria, visual, buzina, mangas, três etapas e sala persistente', { timeout: 5000 }, async t => {
  const { connect } = await fixture(t)
  const a = await connect('Lua')
  const b = await connect('Sol')
  const kit = [6,5,3,4,1]
  a.write('create_room', { series_v1: true, kit })
  const { code, self } = await a.read('room')
  b.write('join_room', { code, series_v1: true })
  async function both(type) {
    const pair = await Promise.all([a.read(type),b.read(type)])
    if (type !== 'room') assert.deepEqual(pair[0], pair[1])
    return pair[0]
  }
  assert.deepEqual((await both('room')).players[0].kit, kit)
  b.write('kit', { kit: [77,2,2,1,1] })
  b.write('series', { cc: 50, cup: true })
  b.write('kit', { kit: [2,2,2,3,0] })
  const peer = (await both('room')).players[1]
  assert.equal(peer.kit[3], 3)
  b.write('horn', { round: 0, sound: 1 })
  assert.equal((await a.read('horn')).sound, 3)
  a.write('series', { cc: 151, cup: true })
  a.write('series', { cc: 150, cup: true })
  const lobby = await both('room')
  assert.equal(lobby.cc, 150)
  assert.equal(lobby.cup, true)
  a.write('track', { track_id: 'andares_isaac' })
  a.write('start')
  let grid
  let last
  for (const [stage, track] of ['lua_europa','cidade_alagada','andares_isaac'].entries()) {
    const start = await both('start')
    assert.equal(start.stage, stage)
    assert.equal(start.track_id, track)
    assert.equal(start.cc, 150)
    if (!grid) grid = start.grid
    assert.equal(grid.length,8)
    assert.deepEqual(start.grid,grid)
    assert.deepEqual(grid[0].kit,kit)
    const { round } = start
    a.write('horn', { round })
    assert.equal((await b.read('horn')).sound, 4)
    b.write('fruit', { round, slot: 10, id: self, amount: 1 })
    a.write('fruit', { round, slot: 10, id: self, amount: 9 })
    a.write('fruit', { round, slot: 10, id: self, amount: 1 })
    assert.equal((await b.read('fruit')).amount,1)
    a.write('fruit', { round, slot: -1, id: self, amount: -3 })
    assert.equal((await b.read('fruit')).amount,-3)
    const times = grid.map((g,i) => [g.id,100+i,2270])
    const stats = [[self,14,9,1,2,0,3,50,1]]
    a.write('results', { round, times: [times[0],times[0]] })
    a.write('results', { round, times, stats })
    last = await both('results')
    assert.deepEqual(last.stats,stats)
    assert.deepEqual(last.scores.map(row => row[1]),[15,12,10,8,6,4,2,1].map(n => n*(stage+1)))
    a.write('results', { round, times })
    b.write('next_heat', { round })
    a.write(stage<2 ? 'next_heat' : 'return_lobby', { round })
  }
  const returned = await both('room')
  assert.equal(returned.code,code)
  assert.equal(returned.stage,0)
  assert.deepEqual(returned.players,lobby.players)
  a.write('series',{cc:50,cup:false})
  assert.equal((await both('room')).cc,50)
  a.write('start')
  const single = await both('start')
  assert.equal(single.cup,false)
  assert.deepEqual(single.scores,[])
})

test('0.6C | avanço automático da Copa e descarte de comandos atrasados', { timeout: 4000 }, async t => {
  const {connect} = await fixture(t,{podiumMs:60})
  const a = await connect('Time')
  a.write('create_room',{series_v1:true})
  await a.read('room')
  a.write('series',{cc:100,cup:true})
  await a.read('room')
  a.write('start')
  for (let i=0;i<3;i++) {
    const {round,grid,stage} = await a.read('start')
    assert.equal(i,stage)
    a.write('return_lobby',{round:round-1})
    a.write('results',{round,times:grid.map((k,j)=>[k.id,90+j,2120])})
    await a.read('results')
  }
  assert.equal((await a.read('room')).stage,0)
})

test('modo de times: alternância livre no lobby, balanceamento de bots e Copa', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const a = await connect('Host')
  const b = await connect('Amigo')
  const c = await connect('Rival')
  a.write('create_room', { series_v1: true })
  const r0 = await a.read('room')
  assert.equal(r0.teams, false)
  assert.equal(r0.players[0].team, 0)
  b.write('join_room', { code: r0.code, series_v1: true })
  await a.read('room')
  const r1 = await b.read('room')
  assert.equal(r1.players[1].team, 1)
  c.write('join_room', { code: r0.code, series_v1: true })
  const all = type => Promise.all([a.read(type), b.read(type), c.read(type)])
  const [r2] = await all('room')
  assert.deepEqual(r2.players.map(p => p.team), [0, 1, 0])

  // Apenas o host pode ligar o modo de times.
  b.write('teams', { teams: true })
  b.write('ping', { time: 42 })
  assert.equal((await b.read('pong')).time, 42)
  a.write('teams', { teams: true })
  const [tOn] = await all('room')
  assert.equal(tOn.teams, true)

  // Amigos podem se juntar no mesmo time (3 humanos no Time Manga) e bots equilibram 4v4.
  b.write('team', { team: 0 })
  const [sameTeam] = await all('room')
  assert.deepEqual(sameTeam.players.map(p => p.team), [0, 0, 0])

  a.write('series', { cc: 100, cup: true })
  await all('room')
  a.write('start')
  const [s0] = await all('start')
  assert.equal(s0.teams, true)
  assert.equal(s0.grid.length, 8)
  assert.equal(s0.grid.filter(g => g.team === 0).length, 4)
  assert.equal(s0.grid.filter(g => g.team === 1).length, 4)
  // Os 3 humanos ficaram no time 0 + 1 bot no time 0 e 4 bots no time 1.
  assert.equal(s0.grid.filter(g => g.id > 0 && g.team === 0).length, 3)
  assert.equal(s0.grid.filter(g => g.id < 0 && g.team === 1).length, 4)

  // Próxima etapa da Copa preserva os mesmos times e bots.
  a.write('results', { round: s0.round, times: s0.grid.map((g, i) => [g.id, 80 + i, 2400]) })
  const [res0] = await all('results')
  assert.equal(res0.teams, true)
  a.write('next_heat', { round: s0.round })
  const [s1] = await all('start')
  assert.deepEqual(s1.grid.map(g => [g.id, g.team]), s0.grid.map(g => [g.id, g.team]))

  // Retorno ao lobby preserva o modo de times e permite troca para 2v1 + bots.
  a.write('results', { round: s1.round, times: s1.grid.map((g, i) => [g.id, 80 + i, 2400]) })
  await all('results')
  a.write('return_lobby', { round: s1.round })
  const [back] = await all('room')
  assert.equal(back.teams, true)
  c.write('team', { team: 1 })
  const [split] = await all('room')
  assert.deepEqual(split.players.map(p => p.team), [0, 0, 1])
})

test('eliminatória, votação de pista com roleta e frases rápidas no lobby', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const a = await connect('Anfitriao')
  const b = await connect('Convidado')
  a.write('create_room', { series_v1: true })
  const r0 = await a.read('room')
  assert.equal(r0.knockout, false)
  assert.equal(r0.vote_mode, false)
  b.write('join_room', { code: r0.code, series_v1: true })
  const both = type => Promise.all([a.read(type), b.read(type)])
  await both('room')

  // Frases rápidas com cooldown anti-spam.
  b.write('chat', { phrase: 2 })
  const [cA, cB] = await both('chat')
  assert.equal(cA.phrase, 2)
  assert.equal(cB.phrase, 2)
  assert.equal(cA.id, cB.id)
  // Spam imediato deve ser ignorado.
  b.write('chat', { phrase: 3 })
  b.write('ping', { time: 77 })
  assert.equal((await b.read('pong')).time, 77)

  // Ativar Eliminatória e Votação da Sala.
  a.write('series', { cc: 150, cup: false, knockout: true })
  const [koRoom] = await both('room')
  assert.equal(koRoom.knockout, true)
  assert.equal(koRoom.cup, false)
  assert.equal(koRoom.teams, false)

  a.write('vote_mode', { vote_mode: true })
  const [vmRoom] = await both('room')
  assert.equal(vmRoom.vote_mode, true)

  // Ambos votam em pistas diferentes com climas.
  a.write('vote', { track_id: 'cidade_alagada', weather: 1 })
  await both('room')
  b.write('vote', { track_id: 'andares_isaac', weather: 1 })
  const [voted] = await both('room')
  assert.deepEqual(voted.players[0].vote, { track_id: 'cidade_alagada', weather: 1 })
  assert.deepEqual(voted.players[1].vote, { track_id: 'andares_isaac', weather: 1 })

  // Largada com roleta escolhe um dos votos e envia roulette.
  a.write('start')
  const [sA, sB] = await both('start')
  assert.equal(sA.knockout, true)
  assert.ok(sA.roulette && sA.roulette.entries.length === 2)
  assert.equal(sA.roulette.winner, sB.roulette.winner)
  const picked = sA.roulette.entries[sA.roulette.winner]
  assert.equal(sA.track_id, picked.track_id)
  assert.equal(sA.weather, picked.weather)

  // Host transmite eliminação durante a corrida.
  a.write('eliminate', { round: sA.round, id: sA.grid[7].id, order: 0 })
  const elim = await b.read('eliminate')
  assert.equal(elim.id, sA.grid[7].id)
  assert.equal(elim.order, 0)

  // Retorno ao lobby limpa votos antigos mantendo modo Eliminatória.
  a.write('results', { round: sA.round, times: sA.grid.map((g, i) => [g.id, 60 + i, 2000]) })
  await both('results')
  a.write('return_lobby', { round: sA.round })
  const [ret] = await both('room')
  assert.equal(ret.knockout, true)
  assert.equal(ret.players[0].vote, null)
  assert.equal(ret.players[1].vote, null)
})

test('sincronização das 5 novas habilidades exclusivas (Tiago, Mobius, Yuri, Caius, Dredk)', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const a = await connect('Host')
  const b = await connect('Convidado')
  a.write('create_room', { series_v1: true, racer: 9 })
  const r0 = await a.read('room')
  b.write('join_room', { code: r0.code, series_v1: true, racer: 12 })
  const both = type => Promise.all([a.read(type), b.read(type)])
  await both('room')
  a.write('start')
  const [sA] = await both('start')
  const { round } = sA
  const hostId = r0.self
  const guestId = sA.grid.find(g => g.id > 0 && g.id !== hostId).id

  // 1. Tiago: Jato Cruzmaltino + obstáculo escorregadio estilo 'poop'.
  a.write('power', { round, id: hostId, item: 'tiago_boost' })
  assert.equal((await b.read('power')).item, 'tiago_boost')
  a.write('slick', { round, key: 1, id: hostId, pose: [1, 0, -5, 0, 1, 0], style: 'poop' })
  assert.equal((await b.read('slick')).style, 'poop')

  // 2. Mobius: Dor na Barriga + efeito 'belly' com push.
  a.write('power', { round, id: hostId, item: 'belly_ache' })
  assert.equal((await b.read('power')).item, 'belly_ache')
  a.write('effect', { round, id: guestId, kind: 'belly', x: 0.8, z: -0.6 })
  assert.equal((await b.read('effect')).kind, 'belly')

  // 3. Yuri: Tapão de Slap Battles com lado + efeito 'slap'.
  a.write('power', { round, id: hostId, item: 'slap_glove', side: 1 })
  assert.equal((await b.read('power')).side, 1)
  a.write('effect', { round, id: guestId, kind: 'slap', x: 1, z: 0 })
  assert.equal((await b.read('effect')).kind, 'slap')

  // 4. Caius: Feitiço Teleguiado (key + target) + impacto 'arcane'.
  a.write('power', { round, id: guestId, item: 'arcane_glide', key: 7, target: hostId })
  const spell = await b.read('power')
  assert.equal(spell.target, hostId)
  a.write('effect', { round, id: hostId, kind: 'arcane', key: 7 })
  assert.equal((await b.read('effect')).kind, 'arcane')

  // 5. Dredk: Ping Alto com vetores from/to.
  a.write('power', { round, id: hostId, item: 'sprint_burst', from: [0, 0, -10], to: [0, 0, -44] })
  const tp = await b.read('power')
  assert.deepEqual(tp.to, [0, 0, -44])
})

test('Copa 2: seleção de Copa 2, avanço pelas 3 novas pistas e votação', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const a = await connect('Host')
  const b = await connect('Convidado')
  a.write('create_room', { series_v1: true, racer: 9, track_id: 'mega_shopping' })
  const r0 = await a.read('room')
  assert.equal(r0.track_id, 'mega_shopping')
  b.write('join_room', { code: r0.code, series_v1: true, racer: 10 })
  const both = type => Promise.all([a.read(type), b.read(type)])
  await both('room')

  // Ativar Copa 2 (cup_index = 1) -> 3 etapas: mega_shopping -> templo_dos_mangos -> expresso_das_nuvens.
  a.write('series', { cup: true, cup_index: 1, cc: 150, knockout: false })
  const [rc] = await both('room')
  assert.equal(rc.cup, true)
  assert.equal(rc.cup_index, 1)
  assert.equal(rc.track_id, 'mega_shopping')

  a.write('start')
  const expected = ['mega_shopping', 'templo_dos_mangos', 'expresso_das_nuvens']
  for (let stage = 0; stage < 3; stage++) {
    const [st] = await both('start')
    assert.equal(st.stage, stage)
    assert.equal(st.cup_index, 1)
    assert.equal(st.track_id, expected[stage])
    a.write('results', { round: st.round, times: st.grid.map((g, i) => [g.id, 60 + i, 2000]) })
    await both('results')
    if (stage < 2) a.write('next_heat', { round: st.round })
    else a.write('return_lobby', { round: st.round })
  }
  const [back] = await both('room')
  assert.equal(back.cup_index, 1)
  assert.equal(back.track_id, 'mega_shopping')

  // Voltar para Corrida Única e testar votação em pistas da Copa 2.
  a.write('series', { cup: false, cup_index: 1, cc: 100, knockout: false })
  await both('room')
  a.write('vote_mode', { vote_mode: true })
  await both('room')
  a.write('vote', { track_id: 'templo_dos_mangos', weather: 1 })
  await both('room')
  b.write('vote', { track_id: 'expresso_das_nuvens', weather: 0 })
  await both('room')
  a.write('start')
  const [vs] = await both('start')
  assert.ok(['templo_dos_mangos', 'expresso_das_nuvens'].includes(vs.track_id))
  assert.equal(vs.roulette.entries.length, 2)
})
