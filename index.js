'use strict'
const { createServer } = require('node:http')
const { randomInt } = require('node:crypto')
const { WebSocketServer, WebSocket } = require('ws')

const CAPACITY = 8
const awards = [15, 12, 10, 8, 6, 4, 2, 1]
const choices = [7, 6, 4, 5, 3]
const validKit = kit => Array.isArray(kit) && kit.length === choices.length &&
  kit.every((v, i) => Number.isInteger(v) && v >= 0 && v < choices[i])
const driver = ({ id, nick, racer, kit, team, vote }) => ({ id, nick, racer, kit, team, vote: vote || null })
const rules = r => ({ series_v1: r.series, cc: r.cc, cup: r.cup, cup_index: r.cup_index, stage: r.stage, teams: r.teams, knockout: r.knockout })
const QUICK_CHAT_COUNT = 6
const { racers: catalog, tracks, cups, protocol } = require('./catalog')
const racers = catalog.map(p => p.name)
const powers = ['', ...catalog.map(p => p.power), 'nitro', 'shield', 'missile', 'emp', 'triple',
  'trap', 'bomb', 'magnet', 'lightning']
const vector = (v, n) => Array.isArray(v) && v.length === n &&
  v.every(x => Number.isFinite(x) && Math.abs(x) <= 1e5)
const roomLimit = room => room.allow_duplicates ? CAPACITY : Math.min(CAPACITY, racers.length)
const firstFree = players => racers.findIndex((_, i) => !players.some(g => g.racer === i))
const racerOK = n => Number.isInteger(n) && n >= 0 && n < racers.length
const frameOK = f => Array.isArray(f) && (f.length === 16 || ([17, 20].includes(f.length) && f[16] >= 0 && f[16] <= 1 &&
    (f.length === 17 || (f[17] >= 0 && f[17] <= 1 && f[18] >= 0 && f[18] <= 1.3 && f[19] >= 0 && f[19] <= 2)))) &&
  f.every((x, i) => i === 9 ? powers.includes(x) : Number.isFinite(x) && Math.abs(x) <= 1e5) &&
  Math.abs(f[4]) <= 100 && Math.abs(f[5]) <= 1 && Math.abs(f[6]) <= 1 &&
  f[13] >= 1 && f[13] <= 1.8

function createRelay({ podiumMs = 15000 } = {}) {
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
    const players = [...room.peers].map(driver)
    for (const p of room.peers) send(p, {
      type: 'room', protocol, ...rules(room), motion_v2: true, round: room.round, code: room.code, self: p.id, host: room.host.id, fill: room.fill, players,
      allow_duplicates: room.allow_duplicates, track_id: room.track_id, weather: room.weather, vote_mode: room.vote_mode, roster_size: racers.length
    })
  }
  // Keep identity, selections and options. Timers from an old round must
  // never interrupt a rematch, even after an early host confirmation.
  function launch(r) {
    const grid = [...r.peers].map(driver)
    r.bots = new Set()
    if (r.stage > 0) {
      for (const bot of r.grid.filter(g => g.id < 0)) {
        grid.push(bot)
        r.bots.add(bot.id)
      }
    }
    while (r.stage === 0 && r.fill && grid.length < roomLimit(r)) {
      const id = -(r.bots.size + 1)
      const free = firstFree(grid)
      const racer = free < 0 ? grid.length % racers.length : free
      const c0 = grid.filter(g => g.team === 0).length
      const c1 = grid.filter(g => g.team === 1).length
      const team = c0 <= c1 ? 0 : 1
      grid.push({ id, nick: racers[racer] + ' CPU ' + (-id), racer, team })
      r.bots.add(id)
    }
    for (const peer of r.peers) peer.hornAt = 0
    r.grid = grid
    let roulette = null
    if (r.cup) {
      r.track_id = cups[r.cup_index][r.stage]
    } else if (r.vote_mode) {
      const votes = [...r.peers].filter(peer => peer.vote && tracks.includes(peer.vote.track_id)).map(peer => ({
        id: peer.id, nick: peer.nick, track_id: peer.vote.track_id, weather: peer.vote.weather || 0
      }))
      const pool = votes.length ? votes : tracks.map(id => ({ id: r.host.id, nick: r.host.nick, track_id: id, weather: 0 }))
      const winner = randomInt(pool.length)
      r.track_id = pool[winner].track_id
      r.weather = pool[winner].weather
      roulette = { entries: pool, winner }
    }
    r.slicks = new Set()
    r.sectors = new Map(grid.map(g => [g.id, 1]))
    r.lastField = 0
    r.fields = new Set()
    r.phase = 'race'
    r.round++
    r.startAt = Date.now() + (roulette ? 6800 : 4000)
    const startMsg = { type: 'start', protocol, ...rules(r), scores: [...r.points], grid, round: r.round, at: r.startAt, track_id: r.track_id, weather: r.weather }
    if (roulette) startMsg.roulette = roulette
    return broadcast(r, startMsg)
  }
  function advance(r, round) {
    if (r.round !== round || r.phase !== 'result' || rooms.get(r.code) !== r) return
    if (!r.cup || r.stage === 2) return returnLobby(r, round)
    clearTimeout(r.podiumTimer)
    r.stage++
    launch(r)
  }
  function returnLobby(room, round) {
    if (room.phase !== 'result' || room.round !== round || rooms.get(room.code) !== room) return
    clearTimeout(room.podiumTimer)
    room.phase = 'lobby'
    room.stage = 0
    room.points.clear()
    room.grid = []
    if (room.cup) room.track_id = cups[room.cup_index][0]
    for (const peer of room.peers) peer.vote = null
    for (const field of ['fields', 'sectors', 'slicks', 'bots', 'startAt', 'lastField', 'podiumTimer']) delete room[field]
    lobby(room)
  }
  function leave(p) {
    const room = p.room
    if (!room) return
    p.room = null
    room.peers.delete(p)
    room.points.delete(p.id)
    if (room.host === p && room.phase === 'result' && room.peers.size) {
      room.host = room.peers.values().next().value
      return returnLobby(room, room.round)
    }
    if (room.host === p) {
      clearTimeout(room.podiumTimer)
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
          series: m.series_v1 === true, cup: false, cup_index: 0, stage: 0, cc: 100, teams: false, knockout: false,
          vote_mode: false, weather: 0, points: new Map(), grid: [],
          track_id: tracks.includes(m.track_id) ? m.track_id : tracks[0], peers: new Set(), round: 0 }
        rooms.set(code, room)
      }
      if (!room) return fail('Sala não encontrada. Confira o código.')
      if (room.phase !== 'lobby') return fail('A corrida já começou. Aguarde a próxima.')
      if (room.peers.size >= roomLimit(room)) {
        return fail('Sala cheia. O limite é de 8 pilotos.')
      }
      if (room.series && m.series_v1 !== true) return fail('Esta sala requer a versão 0.6.0.')
      p.kit = validKit(m.kit) ? m.kit : [0, 0, 0, 0, 0]
      p.hornAt = 0
      p.chatAt = 0
      p.vote = null
      const requested = racerOK(m.racer) ? m.racer : 0
      const players = [...room.peers]
      const taken = !room.allow_duplicates && players.some(g => g.racer === requested)
      p.room = room
      p.racer = taken ? firstFree(players) : requested
      p.nick = nick
      const t0 = players.filter(g => g.team === 0).length
      const t1 = players.filter(g => g.team === 1).length
      p.team = t0 <= t1 ? 0 : 1
      room.peers.add(p)
      lobby(room)
      if (taken) notice('Piloto ocupado. Selecionamos ' + racers[p.racer] + '.')
      return
    }

    const r = p.room
    if (!r) return fail('Entre em uma sala primeiro.')
    const host = p === r.host
    if (m.type === 'horn' && r.series && m.round === r.round && ['race', 'lobby'].includes(r.phase)) {
      if (Date.now() - p.hornAt < 650) return
      p.hornAt = Date.now()
      return broadcast(r, { type: 'horn', id: p.id, sound: p.kit[3], round: r.round }, p)
    }
    if (r.phase === 'lobby') {
      if (r.series && host && m.type === 'series' && [50, 100, 150].includes(m.cc) && typeof m.cup === 'boolean') {
        r.cup = m.cup
        r.cc = m.cc
        if (Number.isInteger(m.cup_index) && m.cup_index >= 0 && m.cup_index < cups.length) r.cup_index = m.cup_index
        if (typeof m.knockout === 'boolean') r.knockout = m.knockout
        if (r.cup) { r.knockout = false; r.vote_mode = false; r.track_id = cups[r.cup_index][0] }
        if (r.knockout) r.teams = false
        if (typeof m.teams === 'boolean' && !r.knockout) r.teams = m.teams
      } else if (host && m.type === 'knockout' && typeof m.knockout === 'boolean') {
        r.knockout = m.knockout
        if (r.knockout) { r.cup = false; r.teams = false }
      } else if (host && m.type === 'teams' && typeof m.teams === 'boolean') {
        r.teams = m.teams
        if (r.teams) r.knockout = false
      } else if (m.type === 'team' && (m.team === 0 || m.team === 1)) {
        p.team = m.team
      } else if (host && !r.cup && m.type === 'vote_mode' && typeof m.vote_mode === 'boolean') {
        r.vote_mode = m.vote_mode
        if (!r.vote_mode) for (const peer of r.peers) peer.vote = null
      } else if (r.vote_mode && !r.cup && m.type === 'vote' && tracks.includes(m.track_id)) {
        const w = Number.isInteger(m.weather) && m.weather >= 0 && m.weather <= 2 ? m.weather : 0
        p.vote = { track_id: m.track_id, weather: w }
      } else if (host && !r.cup && m.type === 'weather' && Number.isInteger(m.weather) && m.weather >= 0 && m.weather <= 2) {
        r.weather = m.weather
      } else if (m.type === 'chat' && Number.isInteger(m.phrase) && m.phrase >= 0 && m.phrase < QUICK_CHAT_COUNT) {
        if (Date.now() - (p.chatAt || 0) < 1500) return
        p.chatAt = Date.now()
        return broadcast(r, { type: 'chat', id: p.id, phrase: m.phrase, round: r.round })
      } else if (r.series && m.type === 'kit' && validKit(m.kit)) {
        p.kit = m.kit
      } else if (m.type === 'choose' && racerOK(m.racer)) {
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
      } else if (host && !r.cup && m.type === 'track' && tracks.includes(m.track_id)) {
        r.track_id = m.track_id
      } else if (host && m.type === 'fill' && typeof m.fill === 'boolean') r.fill = m.fill
      else if (host && m.type === 'start') {
        return launch(r)
      } else return
      return lobby(r)
    }

    if (m.round !== r.round) return
    if (host && m.type === 'next_heat' && r.phase === 'result' && r.cup && r.stage < 2)
      return advance(r, r.round)
    if (host && m.type === 'return_lobby' && r.phase === 'result') {
      return returnLobby(r, r.round)
    }
    if (r.phase !== 'race') return
    if (m.type === 'snapshot' && frameOK(m.frame)) {
      const bots = []
      if (host && Array.isArray(m.bots)) {
        for (const pair of m.bots.slice(0, r.bots.size))
          if (Array.isArray(pair) && pair.length === 2 && r.bots.has(pair[0]) && frameOK(pair[1])) bots.push(pair)
      }
      const now = Date.now()
      const time = Number.isSafeInteger(m.sent_at) && m.sent_at >= now - 500 && m.sent_at <= now + 25 ? m.sent_at : now
      return broadcast(r, { type: 'snapshot', id: p.id, frame: m.frame, bots, time, round: r.round }, p)
    }
    if (m.type === 'use' && !host) return send(r.host, { type: 'use', id: p.id })
    if (!host) return
    // Slicks are reliable events. Send one ground pose on spawn, only IDs on removal.
    const participant = id => r.bots.has(id) || [...r.peers].some(client => client.id === id)
    if (m.type === 'fruit' && r.series && participant(m.id) && Number.isInteger(m.slot) &&
      ((m.slot >= 0 && m.slot < 4096 && m.amount === 1) || (m.slot === -1 && [-2, -3].includes(m.amount))))
      return broadcast(r, { type: 'fruit', id: m.id, slot: m.slot, amount: m.amount, round: r.round }, p)
    if (m.type === 'slick' && Number.isSafeInteger(m.key) && m.key > 0) {
      if (m.pose === undefined) {
        if (!r.slicks.delete(m.key)) return
        return broadcast(r, { type: 'slick', key: m.key, id: participant(m.id) ? m.id : 0 }, p)
      }
      if (r.slicks.size >= 12 || r.slicks.has(m.key) || !Array.isArray(m.pose) ||
          m.pose.length !== 6 || !m.pose.every(n => Number.isFinite(n) && Math.abs(n) <= 1e5) ||
          m.pose[4] < 0.5 || !participant(m.id)) return
      r.slicks.add(m.key)
      const slickEvt = { type: 'slick', key: m.key, id: m.id, pose: m.pose }
      if (m.style === 'poop') slickEvt.style = 'poop'
      return broadcast(r, slickEvt, p)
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
      if (m.item === 'missile' || m.item === 'arcane_glide') {
        if (!Number.isSafeInteger(m.key) || m.key <= 0) return
        event.key = m.key
        event.target = participant(m.target) && m.target !== m.id ? m.target : 0
      }
      if (m.item === 'slap_glove' && [-1, 0, 1].includes(m.side)) {
        event.side = m.side
      }
      if (m.item === 'sprint_burst' && vector(m.from, 3) && vector(m.to, 3)) {
        event.from = m.from
        event.to = m.to
      }
      if (m.item === 'triple') {
        if (![0, 1, 2].includes(m.charges)) return
        event.charges = m.charges
      }
      return broadcast(r, event, p)
    }
    if (m.type === 'effect' && ['tax', 'emp', 'impact', 'block', 'miss', 'sonic', 'sticky', 'shock', 'trap', 'blast', 'drain', 'draft_boost', 'temporal', 'belly', 'slap', 'arcane'].includes(m.kind)) {
      if (m.kind !== 'miss' && !participant(m.id)) return
      const push = ['emp', 'sonic', 'blast', 'temporal', 'belly', 'slap'].includes(m.kind)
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
    if (m.type === 'eliminate' && r.knockout && participant(m.id) && Number.isInteger(m.order) && m.order >= 0)
      return broadcast(r, { type: 'eliminate', id: m.id, order: m.order, round: r.round }, p)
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
      const times = m.times.filter(t => participant(t[0]))
      if (r.series) {
        if (new Set(times.map(t => t[0])).size !== times.length) return
        for (const { id } of r.grid) {
          if (participant(id) && !times.some(row => row[0] === id)) return
        }
      }
      const stats = Array.isArray(m.stats) ? m.stats.slice(0, CAPACITY).filter(
        row => vector(row, 9) && participant(row[0]) && row.slice(1).every(v => v >= 0) && row[1] <= 2048) : []
      if (r.cup) times.forEach(([id], i) => r.points.set(id, (r.points.get(id) || 0) + awards[i]))
      r.phase = 'result'
      r.podiumTimer = setTimeout(advance, podiumMs, r, r.round)
      r.podiumTimer.unref()
      broadcast(r, { type: 'results', times, stats, scores: [...r.points], round: r.round,
        ...rules(r), return_at: Date.now() + podiumMs }, r.series ? null : p)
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
