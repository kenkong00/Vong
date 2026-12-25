/* ================= vong 3D 查看器（three.js 本地 vendor） =================
   支持 FBX（含骨骼动画）/ GLB / GLTF / OBJ / STL / PLY / BLEND（服务端转 glb）
   对外只暴露 open()：加载完成返回一个句柄，app.js 通过句柄控制工具栏。 */
import * as THREE from './vendor/three/three.module.js';
import { OrbitControls } from './vendor/addons/controls/OrbitControls.js';

const SUPPORTED = ['fbx', 'glb', 'gltf', 'obj', 'stl', 'ply', 'blend'];

async function loadAsset(url, ext, onProgress) {
  const prog = (ev) => {
    if (!onProgress) return;
    if (ev && ev.lengthComputable && ev.total > 0) onProgress(ev.loaded / ev.total);
    else onProgress(0);
  };
  const fail = (e) => {
    const m = (e && (e.message || e.target && e.target.status)) || e || '网络错误';
    throw new Error(typeof m === 'string' && m ? m : '文件读取失败');
  };

  if (ext === 'fbx') {
    const { FBXLoader } = await import('./vendor/addons/loaders/FBXLoader.js');
    const loader = new FBXLoader();
    return await new Promise((res, rej) => loader.load(url, (root) => {
      res({ root, clips: root.animations || [] });
    }, prog, fail));
  }
  if (ext === 'glb' || ext === 'gltf' || ext === 'blend') {
    const { GLTFLoader } = await import('./vendor/addons/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    return await new Promise((res, rej) => loader.load(url, (gltf) => {
      res({ root: gltf.scene || gltf.scenes[0], clips: gltf.animations || [] });
    }, prog, fail));
  }
  if (ext === 'obj') {
    const { OBJLoader } = await import('./vendor/addons/loaders/OBJLoader.js');
    const loader = new OBJLoader();
    return await new Promise((res, rej) => loader.load(url, (group) => {
      group.traverse((o) => {
        if (o.isMesh && o.material) {
          // OBJ 默认材质偏暗，给一个柔和的浅灰，看起来接近建模软件
          const m = o.material;
          if (m.color && m.color.getHex() === 0xffffff) m.color.setHex(0xcfd3e0);
        }
      });
      res({ root: group, clips: [] });
    }, prog, fail));
  }
  if (ext === 'stl') {
    const { STLLoader } = await import('./vendor/addons/loaders/STLLoader.js');
    const loader = new STLLoader();
    return await new Promise((res, rej) => loader.load(url, (geo) => {
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color: 0xc4c9d8, roughness: 0.55, metalness: 0.12,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'STL';
      res({ root: mesh, clips: [] });
    }, prog, fail));
  }
  if (ext === 'ply') {
    const { PLYLoader } = await import('./vendor/addons/loaders/PLYLoader.js');
    const loader = new PLYLoader();
    return await new Promise((res, rej) => loader.load(url, (geo) => {
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const hasColor = !!geo.attributes.color;
      const mat = new THREE.MeshStandardMaterial({
        color: hasColor ? 0xffffff : 0xc4c9d8,
        vertexColors: hasColor, roughness: 0.6, metalness: 0.08,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'PLY';
      res({ root: mesh, clips: [] });
    }, prog, fail));
  }
  throw new Error('暂不支持 .' + ext + ' 格式');
}

export async function open(opts) {
  const ext = String(opts.ext || '').toLowerCase();
  if (SUPPORTED.indexOf(ext) < 0) {
    throw new Error('暂不支持 .' + ext + ' 格式');
  }
  const container = opts.container;
  if (!container) throw new Error('查看器容器不存在');

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  } catch (e) {
    throw new Error('当前浏览器无法创建 WebGL 画布');
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.domElement.className = 'm3d-gl';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0d13);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.autoRotateSpeed = 1.6;
  controls.screenSpacePanning = true;
  controls.zoomSpeed = 0.9;

  // 环境光：RoomEnvironment 给 PBR 材质（GLB）提供反射，FBX 的 Phong 材质也能吃到柔光
  let pmrem = null;
  let envRT = null;
  try {
    const { RoomEnvironment } = await import('./vendor/addons/environments/RoomEnvironment.js');
    pmrem = new THREE.PMREMGenerator(renderer);
    envRT = pmrem.fromScene(new RoomEnvironment(renderer), 0.04);
    scene.environment = envRT.texture;
  } catch (e) { /* 环境贴图失败不影响查看 */ }

  scene.add(new THREE.HemisphereLight(0xffffff, 0x262a3a, 0.85));
  const key = new THREE.DirectionalLight(0xffffff, 1.9);
  key.position.set(2.6, 4.2, 3.2);
  const rim = new THREE.DirectionalLight(0x8fb4ff, 1.0);
  rim.position.set(-3.2, 2.4, -2.8);
  const fill = new THREE.DirectionalLight(0xffe2c4, 0.6);
  fill.position.set(-0.5, -2.2, 2.8);
  scene.add(key, rim, fill);

  const pivot = new THREE.Group();
  scene.add(pivot);

  let disposed = false;
  let running = true;
  let raf = 0;
  let root = null;
  let mixer = null;
  let actions = [];
  let currentAction = null;
  let animPlaying = false;
  let animSpeed = 1;
  let grid = null;
  let homePos = new THREE.Vector3(2, 1.4, 3);
  let homeTarget = new THREE.Vector3(0, 0, 0);
  let fitMaxDim = 0;

  const ro = new ResizeObserver(() => resize());
  ro.observe(container);

  function resize() {
    if (disposed) return;
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // 横竖屏切换时按新宽高比重算默认取景距离，避免竖屏把模型裁掉
    if (fitMaxDim > 0) {
      const vf = THREE.MathUtils.degToRad(camera.fov);
      const hf = 2 * Math.atan(Math.tan(vf / 2) * Math.max(0.2, camera.aspect));
      const d = Math.max((fitMaxDim / 2) / Math.tan(vf / 2),
                         (fitMaxDim / 2) / Math.tan(hf / 2)) * 1.22;
      homePos.copy(new THREE.Vector3(0.62, 0.3, 0.92).normalize().multiplyScalar(d));
      camera.near = Math.max(0.001, d / 300);
      camera.far = d * 120;
      camera.updateProjectionMatrix();
      controls.maxDistance = d * 14;
    }
  }
  resize();

  const clock = new THREE.Clock();
  function tick() {
    if (!running) return;
    raf = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.1);
    if (mixer && animPlaying) mixer.update(dt);
    controls.update();
    renderer.render(scene, camera);
  }

  function disposeMaterials(m) {
    if (!m) return;
    const arr = Array.isArray(m) ? m : [m];
    arr.forEach((mat) => {
      if (!mat) return;
      ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap',
        'alphaMap', 'specularMap', 'bumpMap', 'displacementMap', 'envMap'].forEach((k) => {
        if (mat[k] && mat[k].dispose) { try { mat[k].dispose(); } catch (e) { /* ignore */ } }
      });
      if (mat.dispose) { try { mat.dispose(); } catch (e) { /* ignore */ } }
    });
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    running = false;
    cancelAnimationFrame(raf);
    try { ro.disconnect(); } catch (e) { /* ignore */ }
    if (mixer) { try { mixer.stopAllAction(); } catch (e) { /* ignore */ } }
    scene.traverse((o) => {
      if (o.geometry && o.geometry.dispose) { try { o.geometry.dispose(); } catch (e) { /* ignore */ } }
    });
    if (root) {
      root.traverse((o) => {
        if (o.isMesh) disposeMaterials(o.material);
      });
    }
    if (grid) {
      if (grid.geometry) grid.geometry.dispose();
      disposeMaterials(grid.material);
    }
    if (skeleton) {
      if (skeleton.geometry) skeleton.geometry.dispose();
      disposeMaterials(skeleton.material);
      scene.remove(skeleton);
      skeleton = null;
    }
    try { controls.dispose(); } catch (e) { /* ignore */ }
    if (envRT) { try { envRT.dispose(); } catch (e) { /* ignore */ } }
    if (pmrem) { try { pmrem.dispose(); } catch (e) { /* ignore */ } }
    try { renderer.dispose(); } catch (e) { /* ignore */ }
    if (renderer.domElement && renderer.domElement.parentElement) {
      renderer.domElement.parentElement.removeChild(renderer.domElement);
    }
    actions = [];
    currentAction = null;
    mixer = null;
    root = null;
  }

  // ---------- 加载 ----------
  let loaded;
  try {
    loaded = await loadAsset(opts.url, ext, opts.onProgress);
  } catch (e) {
    dispose();
    throw e;
  }
  if (disposed) return { dispose() {} };
  root = loaded.root;
  const clips = loaded.clips || [];
  if (!root) { dispose(); throw new Error('模型文件是空的'); }

  pivot.add(root);
  root.updateMatrixWorld(true);

  // 统计 + 防裁剪（骨骼动画后包围球不准，关掉 SkinnedMesh 的视锥剔除）
  let tris = 0;
  let verts = 0;
  root.traverse((o) => {
    if (o.isMesh) {
      if (o.isSkinnedMesh) o.frustumCulled = false;
      const g = o.geometry;
      if (g && g.attributes && g.attributes.position) {
        const n = g.attributes.position.count;
        verts += n;
        tris += g.index ? g.index.count / 3 : n / 3;
      }
    }
  });

  // 纯动画 FBX（Mixamo animations 里的文件）只有骨骼没有网格：
  // 用 SkeletonHelper 把骨架画出来，播放时能直接看到动作。
  let skeleton = null;
  if (tris === 0) {
    let hasBone = false;
    root.traverse((o) => { if (o.isBone) hasBone = true; });
    if (hasBone) {
      skeleton = new THREE.SkeletonHelper(root);
      if (skeleton.material) {
        skeleton.material.depthTest = true;
        if (skeleton.material.color) skeleton.material.color.setHex(0x6fe3f2);
      }
      skeleton.frustumCulled = false;
      scene.add(skeleton);
      skeleton.updateMatrixWorld(true);
    }
  }

  // 动画先建好：骨架模型要按动画时间点取样，才能算出整段动作的包围盒
  if (clips.length) {
    mixer = new THREE.AnimationMixer(root);
    actions = clips.map((c) => {
      const act = mixer.clipAction(c);
      act.setLoop(THREE.LoopRepeat, Infinity);
      return act;
    });
  }

  function playClip(i) {
    if (!actions.length) return false;
    i = Math.max(0, Math.min(actions.length - 1, i));
    if (currentAction) currentAction.stop();
    currentAction = actions[i];
    currentAction.reset();
    currentAction.timeScale = 1;
    currentAction.play();
    animPlaying = true;
    if (mixer) mixer.timeScale = animSpeed;
    return true;
  }
  if (actions.length) playClip(0);

  let box = new THREE.Box3().setFromObject(root);
  if (tris === 0 && skeleton) {
    // 纯骨骼动画常带 root motion（整个人会游走/位移）：按整段动画取样，
    // 用各时间点骨骼位置的并集当包围盒，相机把整段动作框进视野。
    const bb = new THREE.Box3();
    const v = new THREE.Vector3();
    const dur = (clips[0] && clips[0].duration) || 0;
    const times = dur > 0 ? [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((k) => k * dur) : [0];
    times.forEach((t) => {
      if (mixer && dur > 0) mixer.setTime(t);
      root.updateMatrixWorld(true);
      root.traverse((o) => { if (o.isBone) bb.expandByPoint(o.getWorldPosition(v)); });
    });
    if (mixer) mixer.setTime(0);
    root.updateMatrixWorld(true);
    if (!bb.isEmpty()) box = bb;
  }
  if (box.isEmpty()) {
    // 个别模型没有包围盒（全蒙皮/空节点），退化成单位盒，至少能看见网格
    box = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
  }
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  pivot.position.set(-center.x, -center.y, -center.z);
  // SkeletonHelper 内部把顶点换算到 root 空间、再用 root.matrixWorld 渲染，
  // 所以它天然跟着 pivot 偏移走，不需要（也不能）再手动挪位置。

  // 相机：同时按垂直/水平视场角取景（竖屏 iPad / 手机水平视野更窄，避免模型被裁），斜上方 3/4 视角
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.2, camera.aspect));
  const distV = (maxDim / 2) / Math.tan(vFov / 2);
  const distH = (maxDim / 2) / Math.tan(hFov / 2);
  const dist = Math.max(distV, distH) * 1.22;
  fitMaxDim = maxDim;
  const dir = new THREE.Vector3(0.62, 0.3, 0.92).normalize();
  homePos = dir.multiplyScalar(dist);
  homeTarget = new THREE.Vector3(0, 0, 0);
  camera.near = Math.max(0.001, dist / 300);
  camera.far = dist * 120;
  camera.position.copy(homePos);
  camera.updateProjectionMatrix();
  controls.target.copy(homeTarget);
  controls.minDistance = maxDim * 0.04;
  controls.maxDistance = dist * 14;
  controls.update();

  // 地面网格
  const gridSize = Math.max(1, maxDim * 5);
  grid = new THREE.GridHelper(gridSize, 20, 0x3b4864, 0x1f2636);
  grid.position.y = -size.y / 2;
  if (grid.material) {
    grid.material.transparent = true;
    grid.material.opacity = 0.6;
    grid.material.depthWrite = false;
  }
  scene.add(grid);

  if (opts.onMeta) {
    opts.onMeta({
      tris: Math.round(tris),
      verts: Math.round(verts),
      skeleton: !!skeleton,
      anims: clips.map((c, i) => c.name || ('动画 ' + (i + 1))),
    });
  }

  tick();

  return {
    dispose,
    resetView() {
      camera.position.copy(homePos);
      controls.target.copy(homeTarget);
      controls.update();
    },
    setAutoRotate(on) { controls.autoRotate = !!on; },
    setWireframe(on) {
      if (!root) return;
      root.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const arr = Array.isArray(o.material) ? o.material : [o.material];
        arr.forEach((m) => { if (m && 'wireframe' in m) m.wireframe = !!on; });
      });
    },
    setGrid(on) { if (grid) grid.visible = !!on; },
    toggleAnim() {
      if (!mixer) return false;
      animPlaying = !animPlaying;
      return animPlaying;
    },
    setClip(i) {
      const ok = playClip(i);
      return ok ? animPlaying : false;
    },
    setAnimSpeed(s) {
      animSpeed = s;
      if (mixer) mixer.timeScale = s;
    },
  };
}
