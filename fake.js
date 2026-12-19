// A second peer with no GPU or Godot process. Stay in the adjacent lane on the straight.
const WebSocket = require('ws')
const code = process.argv[2]?.toUpperCase()
const hosting = code === '--HOST'
const ws = new WebSocket(process.env.RELAY || 'ws://127.0.0.1:8080')
const send = (type, fields = {}) => {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type, round, ...fields }))
}
let round, id, timer, startTimer, closeTimer, source, received = 0, chosen = false
const timeout = setTimeout(() => ws.close(), 180000)
ws.on('open', () => send(hosting ? 'create_room' : 'join_room', { protocol: '0.5', code, nick: 'Luna', racer: 1 }))
ws.on('message', bytes => {
  const m = JSON.parse(bytes)
  if (m.type !== 'snapshot') console.log(m.type, JSON.stringify(m).slice(0, 300))
  if (m.type === 'room') {
    id = m.self
    if (!chosen) {
      send('choose', { racer: 2 })
      if (hosting) send('fill', { fill: false })
      chosen = true
    }
    if (hosting && m.players.length === 2 && !startTimer) {
      startTimer = setTimeout(() => send('start'), 16000)
    }
  }
  if (['closed', 'error'].includes(m.type)) ws.close()
  if (m.type === 'start') {
    round = m.round
    source = null
    if (hosting) {
      // Verify host departure during the race, after a short flight demonstration.
      const guest = m.grid[1].id
      setTimeout(() => send('cube', { id: guest, item: 'giant', slot: 0 }), 4700)
      setTimeout(() => send('power', { id, item: 'flight' }), 5100)
      closeTimer = setTimeout(() => ws.close(), 18500)
    }
    timer = setInterval(() => {
      if (!source) return
      const f = [...source]
      f[0] += hosting ? -3.5 : 3.5
      f[9] = ''
      f[10] = f[12] = 0
      f[13] = 1
      if (hosting) {
        const dt = (Date.now() - m.at) / 1000
        f[2] -= Math.min(4, Math.max(0, dt))
        f[8] += Math.min(4, Math.max(0, dt))
        if (dt > 1.1 && dt < 6.1) {
          f[9] = 'flight'
          f[10] = 6.1 - dt
          f[12] = Math.min(2.65, (dt - 1.1) * 4, (6.1 - dt) * 4)
        }
      }
      send('snapshot', { frame: f })
    }, 50)
  }
  if (m.type === 'snapshot') {
    source = m.frame
    if (++received % 100 === 0) console.log(received, 'snapshots, bots:', m.bots.length)
  }
  if (m.type === 'cube' && m.id === id) setTimeout(() => send('use'), 800)
  if (hosting && m.type === 'use') send('power', { id: m.id, item: 'giant' })
  if (m.type === 'results') clearInterval(timer)
})
ws.on('error', err => { console.error(err.message); process.exitCode = 1 })
ws.on('close', () => { clearInterval(timer); clearTimeout(timeout); clearTimeout(startTimer); clearTimeout(closeTimer); console.log('snapshots:', received) })
