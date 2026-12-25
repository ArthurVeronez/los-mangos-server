'use strict'
const fs = require('node:fs')
const path = require('node:path')

// Render may contain only server/. Keep that deployment's manifest in sync in npm test.
function readCatalog() {
  const dir = path.join(__dirname, '..', 'data', 'racers')
  if (!fs.existsSync(dir)) return require('./roster.json').racers
  const pilots = fs.readdirSync(dir).filter(f => f.endsWith('.tres')).map(file => {
    const text = fs.readFileSync(path.join(dir, file), 'utf8')
    const id = Number(/^roster_index = (\d+)/m.exec(text)?.[1])
    const name = /^display_name = "(.+)"/m.exec(text)?.[1]
    const power = /^signature = &"(\w+)"/m.exec(text)?.[1]
    if (!name || !power || !Number.isInteger(id)) throw Error('RacerData inválido: ' + file)
    return { id, name, power }
  }).sort((a, b) => a.id - b.id)
  if (!pilots.length || pilots.some((p, i) => p.id !== i)) throw Error('Índices de pilotos inconsistentes')
  return pilots
}
const racers = readCatalog()
const cups = [
  ['lua_europa', 'cidade_alagada', 'andares_isaac'],
  ['mega_shopping', 'templo_dos_mangos', 'expresso_das_nuvens'],
]
const tracks = cups.flat()
const protocol = '0.6'
module.exports = { racers, tracks, cups, protocol }
if (require.main === module)
  fs.writeFileSync(path.join(__dirname, 'roster.json'), JSON.stringify({ protocol, tracks, racers }, null, 2) + '\n')
