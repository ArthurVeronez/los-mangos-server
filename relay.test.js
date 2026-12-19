const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const WebSocket = require('ws')
const { createRelay } = require('./index')

async function fixture(t) {
  const server = createRelay().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = '127.0.0.1:' + server.address().port
  const sockets = []
  t.after(() => {
    for (const p of sockets) p.terminate()
    server.close()
  })
  const health = () => fetch('http://' + address + '/health').then(res => res.json())
  assert.deepEqual(await health(), { ok: true, protocol: '0.5', rooms: 0 })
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
    p.write = (type, attrs = {}) => p.send(JSON.stringify({ type, protocol: '0.5', nick, ...attrs }))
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

test('oito humanos, escolhas exclusivas, bots e poderes de 0.5', { timeout: 6000 }, async t => {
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
  assert.deepEqual(racers, require('./roster.json'))
  assert.deepEqual(racers.map(r => r.power), ['giant','gas','flight','sugar','oil','tax','sonic','cheddar','rift'])
  assert.deepEqual(tracks, ['lua_europa', 'cidade_alagada', 'andares_isaac'])
  assert.equal(protocol, '0.5')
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
  await relay('effect', { id: other, kind: 'emp', x: 0.6, z: -0.8 })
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

test('protocolo 0.5, Isaac, poderes, campos, setores e chegada em ordem', { timeout: 6000 }, async t => {
  const { connect } = await fixture(t)
  const host = await connect('Jo')
  const guest = await connect('Ana')
  host.write('create_room', { protocol: '0.4' })
  assert.match((await host.read('error')).message, /incompatível/)
  host.write('create_room', { racer: 8, track_id: 'andares_isaac' })
  const { code, self: id, protocol, roster_size } = await host.read('room')
  assert.equal(protocol, '0.5')
  assert.equal(roster_size, 9)
  guest.write('join_room', { code, protocol: '0.4' })
  await guest.read('error')
  guest.write('join_room', { code, racer: 7 })
  await host.read('room')
  const { self: other } = await guest.read('room')
  host.write('start')
  const { round, grid } = await host.read('start')
  const start = await guest.read('start')
  assert.equal(start.track_id, 'andares_isaac')
  assert.equal(start.protocol, '0.5')
  assert.equal(grid.length, 8)
  const verify = async (type, attrs) => {
    host.write(type, { round, ...attrs })
    assert.deepEqual(await guest.read(type), { type, ...attrs })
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
