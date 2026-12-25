/* Fourseat hero: the night table. A round walnut table, four chairs, four brass seat lamps
   and the four mascots: chunky soft-vinyl chess pieces (knight, bishop, rook, queen) in their seat
   colours, with dot eyes that blink. The speaking seat's lamp glows and its piece hops a little.
   Quality: ?q=high|low (auto picks by GPU). Pixel ratio drops only if fps stays under 24 and it helps. */
import * as THREE from '/assets/vendor/three.module.min.js?v=r169'

const SEATS = [
  { id: 'scout', color: 0x2EC4B6, piece: 'knight', blush: '#FF8FA0', face: [0.02, 0.228, 0.03] },
  { id: 'analyst', color: 0x9B7BFF, piece: 'bishop', blush: '#FFA3D0', face: [0, 0.232, 0.04] },
  { id: 'risk', color: 0xFF5A36, piece: 'rook', blush: '#FFB79E', face: [0, 0.142, 0.037] },
  { id: 'trader', color: 0xC6F432, piece: 'queen', blush: '#FFA08A', face: [0, 0.226, 0.04] },
]
const BRASS = 0xC9A35B, WARM = new THREE.Color(0xffc488), BG = 0x0B0A08
const R = 1.55, TOP = 0.76

export function mount({ host, canvas, tags, quality = 'auto', calm = false, seat = 'scout', onReady }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  const info = (() => { try { const gl = renderer.getContext(); const ext = gl.getExtension('WEBGL_debug_renderer_info'); return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '' } catch { return '' } })()
  const tier = quality === 'high' || quality === 'low' ? quality : (/swiftshader|llvmpipe|mali|adreno [1-5]|powervr|intel.*(hd|uhd) graphics [1-6]/i.test(info) ? 'low' : 'high')
  const hi = tier === 'high'
  renderer.setClearColor(BG, 1)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08
  renderer.shadowMap.enabled = hi
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  let dpr = Math.min(devicePixelRatio || 1, 2)
  renderer.setPixelRatio(dpr)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60)

  /* ---------- environment: a dark room with a warm pendant and cool windows, baked once */
  const pmrem = new THREE.PMREMGenerator(renderer)
  const env = new THREE.Scene(); env.background = new THREE.Color(0x050403)
  const panel = (w, h, hex, k, pos) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), side: THREE.DoubleSide }))
    m.position.set(...pos); m.lookAt(0, 0.8, 0); env.add(m)
  }
  panel(3.2, 3.2, 0xffd6a0, 3.2, [0, 7, 0])
  panel(2, 5, 0x5d7896, 0.5, [-8, 2.5, -4]); panel(2, 5, 0x5d7896, 0.4, [-8, 2.5, 3]); panel(2, 5, 0x5d7896, 0.35, [6, 2.5, -7])
  panel(12, 0.5, 0xffa860, 0.45, [0, 1, 9])
  scene.environment = pmrem.fromScene(env, 0.035).texture
  scene.environmentIntensity = 0.5

  /* ---------- textures drawn once on canvases */
  const tex = (w, h, draw, srgb = true) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h)
    const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t
  }
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const veneer = tex(1024, 1024, (g, w) => {
    const c = w / 2, n = 18
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2, mid = (a0 + a1) / 2
      g.save(); g.beginPath(); g.moveTo(c, c); g.arc(c, c, c, a0, a1); g.closePath(); g.clip()
      const grd = g.createRadialGradient(c, c, 0, c, c, c)
      grd.addColorStop(0, i % 2 ? '#5a3520' : '#4c2c1a'); grd.addColorStop(1, i % 2 ? '#3b2213' : '#331d10')
      g.fillStyle = grd; g.fillRect(0, 0, w, w)
      const nx = -Math.sin(mid), ny = Math.cos(mid)
      for (let k = 0; k < 220; k++) {
        const off = (rnd() - 0.5) * 380, dark = rnd() < 0.55
        g.strokeStyle = dark ? `rgba(18,8,3,${0.06 + rnd() * 0.16})` : `rgba(150,96,56,${0.04 + rnd() * 0.1})`
        g.lineWidth = 0.5 + rnd() * 1.8
        g.beginPath(); g.moveTo(c + nx * off, c + ny * off)
        const wob = (rnd() - 0.5) * 18
        g.quadraticCurveTo(c + nx * (off + wob) + Math.cos(mid) * 260, c + ny * (off + wob) + Math.sin(mid) * 260, c + nx * off + Math.cos(mid) * 540, c + ny * off + Math.sin(mid) * 540)
        g.stroke()
      }
      g.restore()
      g.strokeStyle = 'rgba(10,5,2,.55)'; g.lineWidth = 1.2
      g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a0) * c, c + Math.sin(a0) * c); g.stroke()
    }
  })
  const glow = tex(256, 256, (g, w) => {
    const r = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2)
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,.45)'); r.addColorStop(0.6, 'rgba(255,255,255,.08)'); r.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = r; g.fillRect(0, 0, w, w)
  }, false)
  const floorFade = tex(512, 512, (g, w) => {
    const r = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2)
    r.addColorStop(0, '#fff'); r.addColorStop(0.45, '#aaa'); r.addColorStop(1, '#000')
    g.fillStyle = r; g.fillRect(0, 0, w, w)
  }, false)
  const city = tex(2048, 512, (g, w, h) => {
    g.fillStyle = '#060505'; g.fillRect(0, 0, w, h)
    const win = 6, ww = w / win
    for (let i = 0; i < win; i++) {
      const x = i * ww + 26, y = 40, W = ww - 52, H = h - 110
      const sky = g.createLinearGradient(0, y, 0, y + H)
      sky.addColorStop(0, '#0a0f17'); sky.addColorStop(0.7, '#101824'); sky.addColorStop(1, '#1a1a1e')
      g.fillStyle = sky; g.fillRect(x, y, W, H)
      for (let k = 0; k < 260; k++) {
        const px = x + rnd() * W, py = y + H * (0.55 + Math.pow(rnd(), 1.6) * 0.45), s = 0.6 + rnd() * 2.2
        const warm = rnd() < 0.7
        g.fillStyle = warm ? `rgba(255,${170 + rnd() * 60 | 0},${90 + rnd() * 60 | 0},${0.25 + rnd() * 0.6})` : `rgba(150,190,255,${0.2 + rnd() * 0.4})`
        g.beginPath(); g.arc(px, py, s, 0, 7); g.fill()
      }
      g.fillStyle = '#0d0b09'; g.fillRect(x + W / 2 - 3, y, 6, H)
    }
  })
  city.wrapS = THREE.RepeatWrapping; city.repeat.set(3, 1)
  // mascot faces: two dot eyes with a glint and soft cheeks; a second texture with the eyes shut
  const face = (blush, shut) => tex(256, 128, (g, w) => {
    g.fillStyle = blush; g.globalAlpha = 0.6
    for (const x of [40, 216]) { g.beginPath(); g.ellipse(x, 98, 26, 14, 0, 0, 7); g.fill() }
    g.globalAlpha = 1
    if (shut) {
      g.strokeStyle = '#17120C'; g.lineWidth = 10; g.lineCap = 'round'
      for (const x of [86, 170]) { g.beginPath(); g.moveTo(x - 22, 58); g.quadraticCurveTo(x, 74, x + 22, 58); g.stroke() }
    } else {
      g.fillStyle = '#17120C'
      for (const x of [86, 170]) { g.beginPath(); g.ellipse(x, 58, 23, 30, 0, 0, 7); g.fill() }
      g.fillStyle = '#fff'
      for (const x of [86, 170]) { g.beginPath(); g.arc(x + 8, 46, 8, 0, 7); g.fill() }
    }
  })

  /* ---------- materials */
  const M = {
    top: new THREE.MeshPhysicalMaterial({ map: veneer, roughness: 0.3, clearcoat: hi ? 1 : 0.6, clearcoatRoughness: 0.14 }),
    edge: new THREE.MeshStandardMaterial({ color: 0x24140b, roughness: 0.45 }),
    brass: new THREE.MeshStandardMaterial({ color: BRASS, metalness: 1, roughness: 0.32 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x120e0b, roughness: 0.55, metalness: 0.2 }),
    leather: new THREE.MeshPhysicalMaterial({ color: 0x3b2316, roughness: 0.46, sheen: hi ? 0.7 : 0, sheenColor: new THREE.Color(0x8a5a3a), sheenRoughness: 0.45, clearcoat: hi ? 0.25 : 0, clearcoatRoughness: 0.5 }),
    floor: new THREE.MeshStandardMaterial({ color: 0x15110d, roughness: 0.92, alphaMap: floorFade, transparent: true }),
  }

  /* ---------- room */
  const room = new THREE.Mesh(new THREE.CylinderGeometry(17, 17, 11, 72, 1, true), new THREE.MeshBasicMaterial({ map: city, side: THREE.BackSide, color: 0x9a9a9a }))
  room.position.y = 4.2; scene.add(room)
  const floor = new THREE.Mesh(new THREE.CircleGeometry(12, 64), M.floor)
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = hi; scene.add(floor)
  const rug = new THREE.Mesh(new THREE.RingGeometry(3.05, 3.12, 96), new THREE.MeshBasicMaterial({ color: 0x3a2e1e }))
  rug.rotation.x = -Math.PI / 2; rug.position.y = 0.002; scene.add(rug)

  /* ---------- table */
  const table = new THREE.Group(); scene.add(table)
  const topMesh = new THREE.Mesh(new THREE.CylinderGeometry(R, R, 0.07, 128), [M.edge, M.top, M.edge])
  topMesh.position.y = TOP - 0.035; topMesh.castShadow = hi; topMesh.receiveShadow = hi; table.add(topMesh)
  const lip = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.02, R - 0.08, 0.05, 96), M.edge); lip.position.y = TOP - 0.09; table.add(lip)
  const band = new THREE.Mesh(new THREE.TorusGeometry(R, 0.009, 8, 180), M.brass); band.rotation.x = Math.PI / 2; band.position.y = TOP - 0.004; table.add(band)
  const inlay = new THREE.Mesh(new THREE.RingGeometry(R * 0.56, R * 0.565, 160), M.brass); inlay.rotation.x = -Math.PI / 2; inlay.position.y = TOP + 0.0012; table.add(inlay)
  const medal = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.075, 64), M.brass); medal.rotation.x = -Math.PI / 2; medal.position.y = TOP + 0.0012; table.add(medal)
  const col = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, TOP - 0.1, 48), M.dark); col.position.y = (TOP - 0.1) / 2 + 0.04; col.castShadow = hi; table.add(col)
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.68, 0.05, 64), M.dark); foot.position.y = 0.025; table.add(foot)
  const footRing = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.006, 6, 96), M.brass); footRing.rotation.x = Math.PI / 2; footRing.position.y = 0.05; table.add(footRing)

  /* ---------- helpers */
  const slab = (w, d, h, r) => {
    const s = new THREE.Shape(), x = -w / 2, y = -d / 2
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + d - r)
    s.quadraticCurveTo(x + w, y + d, x + w - r, y + d); s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r); s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y)
    const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, h - 0.05), bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: hi ? 4 : 2, curveSegments: 8 })
    g.center(); g.rotateX(-Math.PI / 2); return g
  }
  const lathe = (pts, segs = 48) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), segs)
  const BASE = [[0, 0], [0.074, 0], [0.077, 0.008], [0.073, 0.016], [0.063, 0.022], [0.058, 0.03], [0.064, 0.036], [0.06, 0.042], [0.046, 0.05]]
  const PROFILE = {
    rook: [...BASE, [0.04, 0.06], [0.035, 0.16], [0.04, 0.174], [0.052, 0.18], [0.052, 0.2], [0, 0.2]],
    bishop: [...BASE, [0.035, 0.06], [0.025, 0.15], [0.024, 0.168], [0.042, 0.176], [0.042, 0.184], [0.024, 0.19], [0.03, 0.2], [0.04, 0.224], [0.038, 0.25], [0.028, 0.27], [0.012, 0.284], [0.006, 0.288], [0.012, 0.293], [0.013, 0.3], [0.008, 0.308], [0, 0.311]],
    queen: [...BASE, [0.037, 0.06], [0.027, 0.16], [0.025, 0.178], [0.046, 0.188], [0.046, 0.196], [0.03, 0.2], [0.034, 0.214], [0.052, 0.252], [0.047, 0.258], [0.03, 0.262], [0.022, 0.276], [0.01, 0.29], [0.013, 0.296], [0.011, 0.304], [0, 0.308]],
    knight: [...BASE, [0.04, 0.06], [0.034, 0.088], [0.048, 0.098], [0.046, 0.106], [0, 0.106]],
  }
  const knightHead = () => {
    const s = new THREE.Shape()
    s.moveTo(-0.044, 0); s.lineTo(0.036, 0)
    s.bezierCurveTo(0.042, 0.04, 0.028, 0.058, 0.012, 0.072)
    s.bezierCurveTo(0.03, 0.068, 0.05, 0.07, 0.064, 0.078)
    s.bezierCurveTo(0.075, 0.085, 0.073, 0.1, 0.062, 0.105)
    s.bezierCurveTo(0.042, 0.126, 0.02, 0.15, 0.002, 0.16)
    s.lineTo(0, 0.18); s.lineTo(-0.016, 0.163)
    s.bezierCurveTo(-0.046, 0.15, -0.062, 0.11, -0.056, 0.062)
    s.bezierCurveTo(-0.053, 0.03, -0.05, 0.014, -0.044, 0)
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.036, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.007, bevelSegments: 3, curveSegments: 14 })
    g.translate(0, 0, -0.018); return g
  }

  /* ---------- the four seats */
  const seats = {}
  SEATS.forEach((s, i) => {
    const a = Math.PI / 4 + i * Math.PI / 2
    const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a))
    const color = new THREE.Color(s.color)
    const g = new THREE.Group(); scene.add(g)

    // chair: tufted-leather feel from soft slabs, brass swivel base
    const chair = new THREE.Group()
    const seatM = new THREE.Mesh(slab(0.6, 0.56, 0.11, 0.09), M.leather); seatM.position.y = 0.47
    const back = new THREE.Mesh(slab(0.64, 0.78, 0.12, 0.12), M.leather); back.rotation.x = Math.PI / 2 - 0.16; back.position.set(0, 0.9, 0.3)
    const armL = new THREE.Mesh(slab(0.08, 0.46, 0.18, 0.03), M.leather); armL.position.set(-0.33, 0.6, 0.04)
    const armR = armL.clone(); armR.position.x = 0.33
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.36, 16), M.brass); stem.position.y = 0.24
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 16), M.dark); hub.position.y = 0.06
    chair.add(seatM, back, armL, armR, stem, hub)
    for (let k = 0; k < 5; k++) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.022, 0.04), M.brass)
      const t = k / 5 * Math.PI * 2; leg.position.set(Math.cos(t) * 0.15, 0.045, Math.sin(t) * 0.15); leg.rotation.y = -t; chair.add(leg)
    }
    chair.traverse(o => { if (o.isMesh) { o.castShadow = hi; o.receiveShadow = hi } })
    chair.position.copy(dir).multiplyScalar(R + 0.72)
    chair.lookAt(0, 0, 0); chair.rotateY(Math.PI)
    g.add(chair)

    // chess piece: soft vinyl toy in the seat colour, a little brighter when the seat speaks
    const glass = new THREE.MeshPhysicalMaterial({ color, roughness: 0.4, metalness: 0, clearcoat: hi ? 0.8 : 0.4, clearcoatRoughness: 0.24, sheen: hi ? 0.5 : 0, sheenColor: color.clone().lerp(new THREE.Color(0xffffff), 0.5), sheenRoughness: 0.5, emissive: color, emissiveIntensity: 0.1 })
    const pieceG = new THREE.Group()
    const body = new THREE.Mesh(lathe(PROFILE[s.piece]), glass); pieceG.add(body)
    const trim = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.0035, 6, 48), M.brass); trim.rotation.x = Math.PI / 2; trim.position.y = 0.036; pieceG.add(trim)
    const coreM = new THREE.MeshBasicMaterial({ color: color.clone().lerp(new THREE.Color(0xffffff), 0.55), transparent: true, opacity: 0.25 })
    if (s.piece === 'rook') {
      for (let k = 0; k < 6; k++) { const t = k / 6 * Math.PI * 2; const m = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.036, 0.02), glass); m.position.set(Math.cos(t) * 0.042, 0.218, Math.sin(t) * 0.042); m.rotation.y = -t; pieceG.add(m) }
    }
    if (s.piece === 'queen') {
      for (let k = 0; k < 8; k++) { const t = k / 8 * Math.PI * 2; const m = new THREE.Mesh(new THREE.SphereGeometry(0.0075, 10, 8), M.brass); m.position.set(Math.cos(t) * 0.05, 0.258, Math.sin(t) * 0.05); pieceG.add(m) }
    }
    if (s.piece === 'knight') { const h = new THREE.Mesh(knightHead(), glass); h.position.y = 0.1; pieceG.add(h) }
    const core = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.004, 8, 48), coreM); core.rotation.x = Math.PI / 2; core.position.y = s.piece === 'knight' ? 0.1 : 0.182; pieceG.add(core)
    pieceG.scale.set(2.75, 2.3, 2.75)
    pieceG.position.copy(dir).multiplyScalar(R - 0.46); pieceG.position.y = TOP
    pieceG.lookAt(0, TOP, 0); pieceG.rotateY(Math.PI / 2)
    pieceG.traverse(o => { if (o.isMesh) o.castShadow = hi })
    g.add(pieceG)
    // the face: a billboard that sits on the side of the piece facing the camera
    pieceG.updateMatrixWorld(true)
    const faceAt = pieceG.localToWorld(new THREE.Vector3(s.face[0], s.face[1], 0)).sub(pieceG.position)
    const openT = face(s.blush, false), shutT = face(s.blush, true)
    // polygon offset pulls the face ~0.1 towards the camera in depth only, so the curve of the piece never clips an eye
    const eyeM = new THREE.SpriteMaterial({ map: openT, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -1400 })
    const eye = new THREE.Sprite(eyeM), ew = s.face[2] * 2.75 * 2.15
    eye.scale.set(ew, ew / 2, 1); g.add(eye)

    // brass seat lamp beside the piece
    const side = new THREE.Vector3(-dir.z, 0, dir.x)
    const lamp = new THREE.Group()
    lamp.position.copy(dir).multiplyScalar(R - 0.26).addScaledVector(side, 0.46); lamp.position.y = TOP; lamp.scale.setScalar(1.45)
    const lb = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.056, 0.014, 32), M.brass); lb.position.y = 0.007
    const ls = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.3, 12), M.brass); ls.position.y = 0.16
    const shade = new THREE.Mesh(new THREE.SphereGeometry(0.075, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2.2), new THREE.MeshStandardMaterial({ color: BRASS, metalness: 1, roughness: 0.28, side: THREE.DoubleSide }))
    shade.position.y = 0.3
    const bulbM = new THREE.MeshBasicMaterial({ color: WARM.clone() })
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.02, 16, 12), bulbM); bulb.position.y = 0.285
    const haloM = new THREE.SpriteMaterial({ map: glow, color: WARM.clone(), transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending })
    const halo = new THREE.Sprite(haloM); halo.scale.setScalar(0.32); halo.position.y = 0.27
    lamp.add(lb, ls, shade, bulb, halo)
    lamp.traverse(o => { if (o.isMesh) o.castShadow = false })
    g.add(lamp)
    const light = new THREE.PointLight(WARM.clone(), 0.3, 3.2, 2); light.position.set(0, 0.25, 0); lamp.add(light)

    // pool of light on the veneer
    const poolM = new THREE.MeshBasicMaterial({ map: glow, color: WARM.clone(), transparent: true, opacity: 0.12, depthWrite: false, blending: THREE.AdditiveBlending })
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), poolM)
    pool.rotation.x = -Math.PI / 2; pool.position.copy(dir).multiplyScalar(R - 0.5).addScaledVector(side, 0.22); pool.position.y = TOP + 0.003
    g.add(pool)

    seats[s.id] = { color, glass, coreM, bulbM, haloM, poolM, light, k: s.id === seat ? 1 : 0, anchor: pieceG.position.clone().add(new THREE.Vector3(0, 0.82, 0)),
      piece: pieceG, faceAt, r: s.face[2] * 2.75 + 0.012, eye, eyeM, openT, shutT, blinkAt: 1 + i * 1.3 + Math.random() * 2, hop: 0 }
  })

  /* ---------- light */
  scene.add(new THREE.HemisphereLight(0x4a3a2c, 0x0a0806, 0.8))
  const key = new THREE.SpotLight(0xffd7a6, 26, 12, 0.5, 0.85, 2)
  key.position.set(0.4, 4.6, 0.2); key.target.position.set(0, TOP, 0); scene.add(key, key.target)
  if (hi) { key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0004; key.shadow.radius = 4; key.shadow.camera.near = 2; key.shadow.camera.far = 7 }
  const rim = new THREE.DirectionalLight(0x7f9cc0, 1.1); rim.position.set(-5, 4, -6); scene.add(rim)
  const fill = new THREE.DirectionalLight(0xffb070, 0.25); fill.position.set(4, 2, 4); scene.add(fill)

  /* ---------- speaking */
  let speaking = seat
  const tmp = new THREE.Color()
  function setSeat(id, s, k) {
    s.k = k
    tmp.copy(WARM).lerp(s.color, Math.min(1, k * 1.15))
    s.bulbM.color.copy(tmp).multiplyScalar(0.55 + k * 1.1)
    s.haloM.color.copy(tmp); s.haloM.opacity = 0.22 + k * 0.7
    s.poolM.color.copy(tmp); s.poolM.opacity = 0.08 + k * 0.42
    s.light.color.copy(tmp); s.light.intensity = 0.35 + k * 5.5
    s.glass.emissiveIntensity = 0.1 + k * 0.32
    s.coreM.opacity = 0.18 + k * 0.82
  }
  for (const [id, s] of Object.entries(seats)) setSeat(id, s, s.k)

  /* ---------- camera + loop */
  let w = 0, h = 0, angle = 0.2, t = 0, px = 0, py = 0, tx = 0, ty = 0
  const narrow = () => w < 700
  function size() {
    const r = host.getBoundingClientRect(); w = Math.max(1, r.width); h = Math.max(1, r.height)
    renderer.setSize(w, h, false); camera.aspect = w / h
    camera.fov = narrow() ? 27 : 23
    // on wide screens the copy sits on the left, so shift the table to the right of the frame
    if (narrow()) camera.clearViewOffset(); else camera.setViewOffset(w, h, -w * 0.1, h * 0.02, w, h)
    camera.updateProjectionMatrix()
  }
  size()
  new ResizeObserver(() => { size(); if (calm) draw() }).observe(host)
  if (!calm && matchMedia('(pointer: fine)').matches) addEventListener('pointermove', e => { tx = (e.clientX / innerWidth - 0.5); ty = (e.clientY / innerHeight - 0.5) }, { passive: true })

  const v = new THREE.Vector3()
  function place() {
    const n = narrow(), dist = n ? 7.4 : 8.9, elev = n ? 0.4 : 0.34
    const a = angle + px * 0.1
    const flat = Math.cos(elev + py * -0.04) * dist
    camera.position.set(Math.cos(a) * flat, 0.55 + Math.sin(elev + py * -0.04) * dist, Math.sin(a) * flat)
    camera.lookAt(0, n ? 0.74 : 0.68, 0)
  }
  function labels() {
    for (const [id, s] of Object.entries(seats)) {
      const t = tags[id]; if (!t) continue
      v.copy(s.anchor).project(camera)
      const x = (v.x * 0.5 + 0.5) * w, y = (-v.y * 0.5 + 0.5) * h
      t.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`
    }
  }
  const toCam = new THREE.Vector3(), at = new THREE.Vector3()
  function faces() {
    for (const s of Object.values(seats)) {
      at.copy(s.piece.position).add(s.faceAt)
      toCam.copy(camera.position).sub(at); toCam.y = 0; toCam.normalize()
      s.eye.position.copy(at).addScaledVector(toCam, s.r)
    }
  }
  function draw() { place(); faces(); renderer.render(scene, camera); labels() }

  let running = true, last = performance.now(), frames = 0, acc = 0, tried = false, before = 0, ready = false
  const io = new IntersectionObserver(([e]) => { running = e.isIntersecting }); io.observe(host)
  function tick(now) {
    requestAnimationFrame(tick)
    if (!running || document.hidden) { last = now; return }
    const dt = Math.min(0.05, (now - last) / 1000); last = now
    t += dt; angle = 0.2 + Math.sin(t * 0.05) * 0.38
    px += (tx - px) * Math.min(1, dt * 2); py += (ty - py) * Math.min(1, dt * 2)
    for (const [id, s] of Object.entries(seats)) {
      const target = id === speaking ? 1 : 0
      if (Math.abs(s.k - target) > 0.002) setSeat(id, s, s.k + (target - s.k) * Math.min(1, dt * 3.2))
      // blink at random, sometimes twice
      if (t > s.blinkAt) {
        s.eyeM.map = s.shutT
        if (t > s.blinkAt + 0.13) { s.eyeM.map = s.openT; s.blinkAt = t + (Math.random() < 0.2 ? 0.22 : 2.2 + Math.random() * 4.5) }
      }
      // the speaking piece hops while it talks, the others settle
      s.hop += dt * (id === speaking ? 7 : 0)
      const lift = id === speaking ? Math.abs(Math.sin(s.hop)) * 0.035 * Math.min(1, s.k * 1.4) : s.piece.position.y - TOP
      s.piece.position.y = TOP + (id === speaking ? lift : lift * Math.max(0, 1 - dt * 8))
    }
    draw()
    if (!ready) { ready = true; onReady?.() }
    // adaptive pixel ratio: measure 2 s windows
    frames++; acc += dt
    if (acc > 2) {
      const fps = frames / acc; frames = 0; acc = 0
      if (!tried && fps < 24 && dpr > 1) { tried = true; before = fps; dpr = Math.max(1, dpr * 0.7); renderer.setPixelRatio(dpr); size() }
      else if (tried && before && fps < before * 1.12) { before = 0; dpr = Math.min(devicePixelRatio || 1, 2); renderer.setPixelRatio(dpr); size() }
      else if (tried) before = 0
    }
  }
  if (calm) {
    for (const [id, s] of Object.entries(seats)) setSeat(id, s, id === speaking ? 1 : 0)
    draw(); onReady?.()
  } else requestAnimationFrame(tick)

  return {
    speak(id) {
      speaking = id
      if (calm) { for (const [k, s] of Object.entries(seats)) setSeat(k, s, k === id ? 1 : 0); draw() }
    },
    tier,
  }
}
