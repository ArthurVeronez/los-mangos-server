'use strict'
const { createServer } = require('node:http')
const { randomInt } = require('node:crypto')
const { WebSocketServer, WebSocket } = require('ws')

const CAPACITY = 8
const { racers: catalog, tracks, protocol } = require('./catalog')
const racers = catalog.map(p => p.name)
const powers = ['', ...catalog.map(p => p.power), 'nitro', 'shield', 'missile', 'emp', 'triple',
  'trap', 'bomb', 'magnet', 'lightning']
const vector = (v, n) => Array.isArray(v) && v.length === n &&
  v.every(x => Number.isFinite(x) && Math.abs(x) <= 1e5)
const roomLimit = room => room.allow_duplicates ? CAPACITY : Math.min(CAPACITY, racers.length)
const firstFree = players => racers.findIndex((_, i) => !players.some(g => g.racer === i))
const racerOK = n => Number.isInteger(n) && n >= 0 && n < racers.length
const frameOK = f => Array.isArray(f) && (f.length === 16 || (f.length === 17 && f[16] >= 0 && f[16] <= 1)) &&
  f.every((x, i) => i === 9 ? powers.includes(x) : Number.isFinite(x) && Math.abs(x) <= 1e5) &&
  Math.abs(f[4]) <= 100 && Math.abs(f[5]) <= 1 && Math.abs(f[6]) <= 1 &&
  f[13] >= 1 && f[13] <= 1.8

function createRelay() {
  const rooms = new Map()
  const http = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/health') return res.end(JSON.stringify({ ok: true, protocol, rooms: rooms.size }))
    res.writeHead(404).end('{}')
  })
  const wss = new WebSocketServer({ server: http, maxPayload: 16384, perMessageDeflate: false })
  let nextId = 1

  function send(p, data) {
    if (p.readyState !== WebSocket.OPEN) return
    if (p.bufferedAmount > 262144) return p.terminate()
    p.send(JSON.stringify(data))
  }
  function broadcast(room, data, except) {
    for (const p of room.peers) if (p !== except) send(p, data)
  }
  function lobby(room) {
    const players = [...room.peers].map(({ id, nick, racer }) => ({ id, nick, racer }))
    for (const p of room.peers) send(p, {
      type: 'room', protocol, code: room.code, self: p.id, host: room.host.id, fill: room.fill, players,
      allow_duplicates: room.allow_duplicates, track_id: room.track_id, roster_size: racers.length
    })
  }
  function leave(p) {
    const room = p.room
    if (!room) return
    p.room = null
    room.peers.delete(p)
    if (room.host === p) {
      rooms.delete(room.code)
      for (const client of room.peers) {
        client.room = null
        send(client, { type: 'closed', message: 'O anfitrião saiu. A sala foi encerrada.' })
      }
      room.peers.clear()
    } else if (room.phase === 'lobby') lobby(room)
    else broadcast(room, { type: 'left', id: p.id })
  }

  function receive(p, m) {
    const notice = message => send(p, { type: 'notice', message })
    const fail = message => send(p, { type: 'error', message })
    if (!m || typeof m.type !== 'string') return
    if (m.type === 'ping' && Number.isFinite(m.time))
      return send(p, { type: 'pong', time: m.time, now: Date.now() })
    if (m.type === 'leave') return leave(p)
    if (m.type === 'create_room' || m.type === 'join_room') {
      if (m.protocol !== protocol) return fail('Relay incompatível. Use o protocolo ' + protocol + '.')
      if (p.room) return fail('Você já está em uma sala.')
      const nick = typeof m.nick === 'string' ? m.nick.trim() : ''
      if (!nick || [...nick].length > 16 || /[\x00-\x1f\x7f]/.test(nick)) return fail('Informe um apelido de até 16 caracteres.')
      let room = rooms.get(m.code)
      if (m.type === 'create_room') {
        let code
        do { code = Array.from({ length: 4 }, () => String.fromCharCode(65 + randomInt(26))).join('') } while (rooms.has(code))
        room = { code, host: p, phase: 'lobby', fill: true, allow_duplicates: true,
          track_id: tracks.includes(m.track_id) ? m.track_id : tracks[0], peers: new Set(), round: 0 }
        rooms.set(code, room)
      }
      if (!room) return fail('Sala não encontrada. Confira o código.')
      if (room.phase !== 'lobby') return fail('A corrida já começou. Aguarde a próxima.')
      if (room.peers.size >= roomLimit(room)) {
        return fail('Sala cheia. O limite é de 8 pilotos.')
      }
      const requested = racerOK(m.racer) ? m.racer : 0
      const players = [...room.peers]
      const taken = !room.allow_duplicates && players.some(g => g.racer === requested)
      p.room = room
      p.racer = taken ? firstFree(players) : requested
      p.nick = nick
      room.peers.add(p)
      lobby(room)
      if (taken) notice('Piloto ocupado. Selecionamos ' + racers[p.racer] + '.')
      return
    }

    const r = p.room
    if (!r) return fail('Entre em uma sala primeiro.')
    const host = p === r.host
    if (r.phase === 'lobby') {
      if (m.type === 'choose' && racerOK(m.racer)) {
        if (!r.allow_duplicates && [...r.peers].some(client => client !== p && client.racer === m.racer))
          return notice('Piloto já escolhido. Escolha outro corredor.')
        p.racer = m.racer
      } else if (host && m.type === 'allow_duplicates' && typeof m.allow_duplicates === 'boolean') {
        // Preserve the first pick. Move later duplicates to a free driver and tell them.
        const seated = []
        const moved = []
        if (!m.allow_duplicates) {
          for (const client of r.peers) {
            if (seated.some(other => other.racer === client.racer)) {
              client.racer = firstFree([...r.peers])
              moved.push(client)
            }
            seated.push(client)
          }
        }
        r.allow_duplicates = m.allow_duplicates
        lobby(r)
        for (const client of moved)
          send(client, { type: 'notice', message: 'Sem repetidos. Seu piloto agora é ' + racers[client.racer] + '.' })
        if (moved.length) notice('Pilotos repetidos foram trocados por pilotos livres.')
        return
      } else if (host && m.type === 'track' && tracks.includes(m.track_id)) {
        r.track_id = m.track_id
      } else if (host && m.type === 'fill' && typeof m.fill === 'boolean') r.fill = m.fill
      else if (host && m.type === 'start') {
        const grid = [...r.peers].map(({ id, nick, racer }) => ({ id, nick, racer }))
        r.bots = new Set()
        while (r.fill && grid.length < roomLimit(r)) {
          const id = -(r.bots.size + 1)
          const free = firstFree(grid)
          const racer = free < 0 ? grid.length % racers.length : free
          grid.push({ id, nick: racers[racer] + ' CPU ' + (-id), racer })
          r.bots.add(id)
        }
        r.slicks = new Set()
        r.sectors = new Map(grid.map(g => [g.id, 1]))
        r.lastField = 0
        r.fields = new Set()
        r.phase = 'race'
        r.round++
        r.startAt = Date.now() + 4000
        return broadcast(r, { type: 'start', protocol, grid, round: r.round, at: r.startAt, track_id: r.track_id })
      } else return
      return lobby(r)
    }

    if (m.round !== r.round) return
    if (host && m.type === 'return_lobby' && r.phase === 'result') {
      r.phase = 'lobby'
      return lobby(r)
    }
    if (r.phase !== 'race') return
    if (m.type === 'snapshot' && frameOK(m.frame)) {
      const bots = []
      if (host && Array.isArray(m.bots)) {
        for (const pair of m.bots.slice(0, r.bots.size))
          if (Array.isArray(pair) && pair.length === 2 && r.bots.has(pair[0]) && frameOK(pair[1])) bots.push(pair)
      }
      return broadcast(r, { type: 'snapshot', id: p.id, frame: m.frame, bots, time: Date.now() }, p)
    }
    if (m.type === 'use' && !host) return send(r.host, { type: 'use', id: p.id })
    if (!host) return
    // Slicks are reliable events. Send one ground pose on spawn, only IDs on removal.
    const participant = id => r.bots.has(id) || [...r.peers].some(client => client.id === id)
    if (m.type === 'slick' && Number.isSafeInteger(m.key) && m.key > 0) {
      if (m.pose === undefined) {
        if (!r.slicks.delete(m.key)) return
        return broadcast(r, { type: 'slick', key: m.key, id: participant(m.id) ? m.id : 0 }, p)
      }
      if (r.slicks.size >= 12 || r.slicks.has(m.key) || !Array.isArray(m.pose) ||
          m.pose.length !== 6 || !m.pose.every(n => Number.isFinite(n) && Math.abs(n) <= 1e5) ||
          m.pose[4] < 0.5 || !participant(m.id)) return
      r.slicks.add(m.key)
      return broadcast(r, { type: 'slick', key: m.key, id: m.id, pose: m.pose }, p)
    }
    // Only the host owns pickups, collisions, finish times and results.
    if (m.type === 'sector' && r.track_id === 'andares_isaac' && participant(m.id) &&
        [2, 3].includes(m.sector) && m.sector === r.sectors.get(m.id) + 1) {
      r.sectors.set(m.id, m.sector)
      return broadcast(r, { type: 'sector', id: m.id, sector: m.sector }, p)
    }
    if (m.type === 'field_end' && vector(m.point, 3) && r.fields.delete(m.field))
      return broadcast(r, { type: 'field_end', field: m.field, point: m.point }, p)
    if (m.type === 'cube' && powers.includes(m.item) && Number.isInteger(m.slot) && m.slot >= 0 &&
        (m.item === '' ? m.id === 0 : participant(m.id)))
      broadcast(r, { type: 'cube', id: m.id, slot: m.slot, item: m.item }, p)
    if (m.type === 'power' && participant(m.id) && m.item && powers.includes(m.item)) {
      const event = { type: 'power', id: m.id, item: m.item }
      if (['cheddar', 'trap', 'bomb', 'magnet', 'lightning', 'rift'].includes(m.item)) {
        if (!Number.isSafeInteger(m.field) || m.field <= r.lastField) return
        if (['cheddar', 'trap', 'bomb'].includes(m.item)) {
          if (!vector(m.pose, 6) || m.pose[4] < 0.5 || !vector(m.route, 4)) return
          event.pose = m.pose
          event.route = m.route
          if (m.item !== 'cheddar') r.fields.add(m.field)
        } else if (m.item !== 'rift') {
          const limit = m.item === 'magnet' ? 1 : 3
          if (!Array.isArray(m.targets) || m.targets.length > limit ||
              m.targets.some(id => id === m.id || !participant(id)) ||
              new Set(m.targets).size !== m.targets.length) return
          event.targets = m.targets
        }
        event.field = r.lastField = m.field
      }
      if (m.item === 'missile') {
        if (!Number.isSafeInteger(m.key) || m.key <= 0) return
        event.key = m.key
        event.target = participant(m.target) && m.target !== m.id ? m.target : 0
      }
      if (m.item === 'triple') {
        if (![0, 1, 2].includes(m.charges)) return
        event.charges = m.charges
      }
      return broadcast(r, event, p)
    }
    if (m.type === 'effect' && ['tax', 'emp', 'impact', 'block', 'miss', 'sonic', 'sticky', 'shock', 'trap', 'blast', 'drain', 'draft_boost'].includes(m.kind)) {
      if (m.kind !== 'miss' && !participant(m.id)) return
      const push = ['emp', 'sonic', 'blast'].includes(m.kind)
      if (push && ![m.x, m.z].every(v => Number.isFinite(v) && Math.abs(v) <= 1.001)) return
      const event = { type: 'effect', kind: m.kind, id: m.kind === 'miss' ? 0 : m.id }
      if (m.kind === 'draft_boost') {
        if (!Number.isFinite(m.amount) || m.amount < 0 || m.amount > 6) return
        event.amount = m.amount
      }
      if (push) Object.assign(event, { x: m.x, z: m.z })
      if (Number.isSafeInteger(m.key) && m.key > 0) event.key = m.key
      return broadcast(r, event, p)
    }
    if (m.type === 'hit' && Number.isFinite(m.x) && Number.isFinite(m.z))
      for (const client of r.peers) if (m.id === client.id)
        send(client, { type: 'hit', x: m.x, z: m.z, smash: !!m.smash })
    if (m.type === 'finish' && participant(m.id) && Number.isFinite(m.seconds) && m.seconds >= 0 &&
        (r.track_id !== 'andares_isaac' || r.sectors.get(m.id) === 3) && r.sectors.has(m.id)) {
      r.sectors.delete(m.id)
      return broadcast(r, { type: 'finish', id: m.id, seconds: m.seconds }, p)
    }
    if (m.type === 'results' && Array.isArray(m.times) && m.times.length <= CAPACITY &&
      m.times.every(t => Array.isArray(t) && t.length === 3 && t.every(Number.isFinite))) {
      r.phase = 'result'
      broadcast(r, { type: 'results', times: m.times }, p)
    }
  }

  wss.on('connection', p => {
    p.id = nextId++
    p.alive = true
    p.on('pong', () => { p.alive = true })
    p.on('error', () => p.terminate())
    p.once('close', () => leave(p))
    let budget = 90
    let last = Date.now()
    p.on('message', (data, binary) => {
      const now = Date.now()
      budget = Math.min(90, budget + (now - last) * 0.06)
      last = now
      if (--budget < 0 || binary) return p.close(1008)
      let msg
      try { msg = JSON.parse(data) } catch { return p.close(1007) }
      receive(p, msg)
    })
  })
  const heartbeat = setInterval(() => {
    for (const p of wss.clients) {
      if (!p.alive) p.terminate()
      else { p.alive = false; p.ping() }
    }
  }, 10000)
  heartbeat.unref()
  http.once('close', () => clearInterval(heartbeat))
  return http
}
module.exports = { createRelay }
if (require.main === module) {
  const port = Number(process.env.PORT || 8080)
  createRelay().listen(port, process.env.HOST || '0.0.0.0', () => console.log('Relay ativo na porta', port))
}
