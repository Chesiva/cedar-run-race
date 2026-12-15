import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const canvas = document.querySelector('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.innerWidth < 800;
const DPR = isMobile ? 1.0 : Math.min(window.devicePixelRatio || 1, 1.25);
renderer.setPixelRatio(DPR);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.shadowMap.needsUpdate = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xd5dcd7);
scene.fog = new THREE.FogExp2(0xcad3ce, 0.0068);

// Procedural Atmospheric Sky Gradient Dome (horizon haze -> upper sky + diffused sun glow)
const skyUniforms = {
  uZenith: { value: new THREE.Color(0x7d9bb0) },
  uHorizon: { value: new THREE.Color(0xc5d0cb) },
  uSunDir: { value: new THREE.Vector3(0.55, 0.62, 0.24).normalize() },
  uSunGlowColor: { value: new THREE.Color(0xffe9c7) },
  uSunGlowAmt: { value: 0.34 },
};
const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(195, 16, 12),
  new THREE.ShaderMaterial({
    uniforms: skyUniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision mediump float;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSunGlowColor;
      uniform float uSunGlowAmt;
      varying vec3 vLocalPos;
      void main() {
        vec3 dir = normalize(vLocalPos);
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uZenith, pow(h, 0.52));
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float sunGlow = pow(sunDot, 7.0) * 0.42 + pow(sunDot, 36.0) * 0.55;
        col += uSunGlowColor * sunGlow * uSunGlowAmt;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  })
);
skyDome.frustumCulled = false;
scene.add(skyDome);

// Instant IBL fallback while local 1K forest HDRI loads
const pmremGenerator = new THREE.PMREMGenerator(renderer);
scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.45;
pmremGenerator.dispose();

new HDRLoader().load('./assets/forest_slope_1k.hdr', (hdr) => {
  const envPmrem = new THREE.PMREMGenerator(renderer);
  envPmrem.compileEquirectangularShader();
  const envRT = envPmrem.fromEquirectangular(hdr);
  const prevEnv = scene.environment;
  scene.environment = envRT.texture;
  scene.environmentIntensity = activePreset.envInt;
  hdr.dispose();
  envPmrem.dispose();
  if (prevEnv && prevEnv.dispose) prevEnv.dispose();
});

const camera = new THREE.PerspectiveCamera(56, 1, 0.1, 220);

let lastW = 0;
let lastH = 0;
function syncSize() {
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  if (w > 0 && h > 0 && (w !== lastW || h !== lastH)) {
    lastW = w;
    lastH = h;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
}
syncSize();

Object.assign(window, { renderer, scene });

// Overcast/Sunlit forest lighting + Volumetric Sunbeams + Car SpotLight Headlights
const hemiLight = new THREE.HemisphereLight(0xcde2d9, 0x10180e, 0.52);
scene.add(hemiLight);

const sun = new THREE.DirectionalLight(0xffebc9, 2.85);
sun.position.set(20, 22, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(isMobile ? 512 : 1024, isMobile ? 512 : 1024);
sun.shadow.bias = -0.00065;
sun.shadow.normalBias = 0.032;
const sCam = sun.shadow.camera;
sCam.near = 1;
sCam.far = 74;
sCam.left = -18;
sCam.right = 18;
sCam.top = 24;
sCam.bottom = -14;
scene.add(sun);
scene.add(sun.target);

// Fast forward-only SpotLight for realistic car headlight illumination (no extra shadow pass)
const headLight = new THREE.SpotLight(0xfff4de, 0, 85, 0.48, 0.65, 1.35);
headLight.castShadow = false;
scene.add(headLight);
scene.add(headLight.target);

// Winding, undulating country forest road math
const ROAD_WIDTH = 8.4;
const LANE_X = [-2.4, 0, 2.4];
const SEGMENT_LEN = 38;
const NUM_SEGMENTS = 4;

function getRoadX(z) {
  return Math.sin(z * 0.015) * 5.8 + Math.sin(z * 0.0062) * 9.0;
}

function getRoadY(z) {
  return Math.sin(z * 0.019) * 5.2 + Math.cos(z * 0.0085) * 4.4 + Math.sin(z * 0.045) * 1.35;
}

function getRoadAngleY(z) {
  const dx = getRoadX(z - 1.0) - getRoadX(z + 1.0);
  return Math.atan2(-dx, 2.0);
}

function getRoadSlopeX(z) {
  const dy = getRoadY(z - 1.0) - getRoadY(z + 1.0);
  return Math.atan2(dy, 2.0);
}

// Load real 1K PBR Texture Maps (color maps tagged SRGBColorSpace, normal/roughness linear)
const texLoader = new THREE.TextureLoader();
const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

function loadTex(path, rx = 1, ry = 1, isColor = true) {
  const t = texLoader.load(path);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = maxAniso;
  if (isColor) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// Organic ragged road edge alpha mask
const roadAlphaTex = (() => {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    const ny = (y / 128) * Math.PI * 2;
    const edgeNoiseL = Math.sin(ny * 3) * 0.018 + Math.cos(ny * 7) * 0.012;
    const edgeNoiseR = Math.cos(ny * 4) * 0.018 + Math.sin(ny * 9) * 0.012;
    for (let x = 0; x < 128; x++) {
      const u = x / 127;
      const distL = u - (0.07 + edgeNoiseL);
      const distR = (0.93 + edgeNoiseR) - u;
      const d = Math.min(distL, distR);
      const grain = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;
      const alpha = Math.max(0, Math.min(1, d / 0.1 + (grain - 0.5) * 0.18));
      const a = Math.round(alpha * 255);
      const idx = (y * 128 + x) * 4;
      img.data[idx] = a;
      img.data[idx + 1] = a;
      img.data[idx + 2] = a;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
})();

const roadWetUniform = { value: 0.0 };
const windTimeUniform = { value: 0.0 };
const sunDappleUniform = { value: 0.92 };

const roadMat = new THREE.MeshStandardMaterial({
  map: loadTex('./assets/textures/gravel_road_diff.jpg', 4.0, 12.5, true),
  normalMap: loadTex('./assets/textures/gravel_road_nor.jpg', 4.0, 12.5, false),
  normalScale: new THREE.Vector2(2.1, 2.1),
  roughnessMap: loadTex('./assets/textures/gravel_road_rough.jpg', 4.0, 12.5, false),
  color: 0xaba79d,
  alphaMap: roadAlphaTex,
  transparent: true,
  depthWrite: false,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  roughness: 0.92,
  metalness: 0.02,
  envMapIntensity: 0.38,
});
roadMat.customProgramCacheKey = () => 'forest-road-v3';
roadMat.onBeforeCompile = (shader) => {
  shader.uniforms.uRoadWet = roadWetUniform;
  shader.uniforms.uSunDapple = sunDappleUniform;
  shader.uniforms.uSkyHorizon = skyUniforms.uHorizon;
  shader.vertexShader = `varying vec3 vWorldPos;\nvarying vec2 vRoadUv;\n` + shader.vertexShader;
  shader.vertexShader = shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
    vRoadUv = uv;
    vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
  );
  shader.fragmentShader =
    `uniform float uRoadWet;\nuniform float uSunDapple;\nuniform vec3 uSkyHorizon;\nvarying vec3 vWorldPos;\nvarying vec2 vRoadUv;\n` +
    shader.fragmentShader;
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <map_fragment>',
    `#include <map_fragment>
    float roadWobble = sin(vWorldPos.z * 0.06) * 0.025 + cos(vWorldPos.z * 0.17) * 0.012;
    float trackU = vRoadUv.x + roadWobble;
    float dL = max(0.0, 1.0 - abs(trackU - 0.33) * 7.2);
    float dR = max(0.0, 1.0 - abs(trackU - 0.67) * 7.2);
    float tireRuts = clamp(dL * dL + dR * dR, 0.0, 1.0);
    float edgeSoil = smoothstep(0.16, 0.02, vRoadUv.x) + smoothstep(0.84, 0.98, vRoadUv.x);
    float gritPatch = 0.5 + 0.5 * sin(vWorldPos.z * 0.21 + vWorldPos.x * 0.45) * cos(vWorldPos.x * 0.38 - vWorldPos.z * 0.11);
    diffuseColor.rgb *= mix(1.06, 0.70, tireRuts * 0.85);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.23, 0.19), tireRuts * 0.28);
    // Mountain Village asphalt tarmac + faded dashed centerline transition
    float zCycle = mod(abs(vWorldPos.z), 640.0);
    float villageMask = smoothstep(85.0, 120.0, zCycle) * (1.0 - smoothstep(355.0, 395.0, zCycle));
    float tarmacSpan = smoothstep(0.10, 0.22, vRoadUv.x) * (1.0 - smoothstep(0.78, 0.90, vRoadUv.x));
    float asphaltMix = villageMask * tarmacSpan;
    vec3 tarmacCol = vec3(0.15, 0.16, 0.17) * mix(0.88, 1.12, gritPatch);
    float dashStripe = step(0.42, fract(abs(vWorldPos.z) * 0.11)) * smoothstep(0.018, 0.005, abs(vRoadUv.x - 0.5));
    tarmacCol = mix(tarmacCol, vec3(0.76, 0.72, 0.52), dashStripe * 0.65);
    diffuseColor.rgb = mix(diffuseColor.rgb, tarmacCol, asphaltMix * 0.82);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.20, 0.25, 0.14), clamp(edgeSoil, 0.0, 1.0) * 0.65);
    diffuseColor.rgb *= mix(0.88, 1.12, gritPatch);
    diffuseColor.rgb *= mix(1.0, 0.72, uRoadWet * 0.72);
    if (uRoadWet > 0.01) {
      float pn = sin(vWorldPos.x * 1.35 + vWorldPos.z * 0.42) * cos(vWorldPos.z * 0.29 - vWorldPos.x * 0.75);
      float puddleMask = smoothstep(0.18, 0.62, pn * 0.75 + tireRuts * 0.45) * uRoadWet;
      vec3 rView = normalize(cameraPosition - vWorldPos);
      float fresnel = pow(1.0 - max(rView.y, 0.05), 3.0);
      diffuseColor.rgb = mix(diffuseColor.rgb, uSkyHorizon * 0.92, puddleMask * (0.22 + 0.55 * fresnel));
    }
    float canopyRaw = sin(vWorldPos.z * 0.14 + vWorldPos.x * 0.22) * cos(vWorldPos.z * 0.09 - vWorldPos.x * 0.19);
    float dapple = smoothstep(-0.12, 0.52, canopyRaw);
    diffuseColor.rgb *= mix(1.0, mix(0.78, 1.26, dapple), uSunDapple);`
  );
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <roughnessmap_fragment>',
    `#include <roughnessmap_fragment>
    float wWobble = sin(vWorldPos.z * 0.06) * 0.025 + cos(vWorldPos.z * 0.17) * 0.012;
    float wL = max(0.0, 1.0 - abs(vRoadUv.x + wWobble - 0.33) * 7.2);
    float wR = max(0.0, 1.0 - abs(vRoadUv.x + wWobble - 0.67) * 7.2);
    float wRut = clamp(wL * wL + wR * wR, 0.0, 1.0);
    roughnessFactor = clamp(roughnessFactor * mix(1.04, 0.84, wRut), 0.18, 1.0);
    if (uRoadWet > 0.01) {
      float n1 = sin(vWorldPos.x * 1.35 + vWorldPos.z * 0.42) * cos(vWorldPos.z * 0.29 - vWorldPos.x * 0.75);
      float puddle = smoothstep(0.18, 0.62, n1 * 0.75 + wRut * 0.45) * uRoadWet;
      roughnessFactor = mix(roughnessFactor, 0.08, puddle);
    }`
  );
};

const floorMat = new THREE.MeshStandardMaterial({
  map: loadTex('./assets/textures/forest_leaves_02_diff.jpg', 28, 10, true),
  normalMap: loadTex('./assets/textures/forest_leaves_02_nor.jpg', 28, 10, false),
  normalScale: new THREE.Vector2(1.35, 1.35),
  roughnessMap: loadTex('./assets/textures/forest_leaves_02_rough.jpg', 28, 10, false),
  color: 0x67794a,
  roughness: 0.95,
  metalness: 0.0,
  envMapIntensity: 0.22,
});
floorMat.customProgramCacheKey = () => 'forest-floor-v2';
floorMat.onBeforeCompile = (shader) => {
  shader.uniforms.uSunDapple = sunDappleUniform;
  shader.vertexShader = `varying vec3 vWorldPos;\n` + shader.vertexShader;
  shader.vertexShader = shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
    vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
  );
  shader.fragmentShader = `uniform float uSunDapple;\nvarying vec3 vWorldPos;\n` + shader.fragmentShader;
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <map_fragment>',
    `#include <map_fragment>
    float mossNoise = sin(vWorldPos.x * 0.28 + cos(vWorldPos.z * 0.19) * 1.7) * cos(vWorldPos.z * 0.23 - sin(vWorldPos.x * 0.21));
    float mossPatch = smoothstep(0.1, 0.68, mossNoise);
    float humusPatch = smoothstep(0.18, 0.72, -mossNoise);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.19, 0.29, 0.12), mossPatch * 0.44);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.22, 0.17, 0.11), humusPatch * 0.42);
    float canopyRaw = sin(vWorldPos.z * 0.14 + vWorldPos.x * 0.22) * cos(vWorldPos.z * 0.09 - vWorldPos.x * 0.19);
    float dapple = smoothstep(-0.1, 0.54, canopyRaw);
    diffuseColor.rgb *= mix(1.0, mix(0.72, 1.24, dapple), uSunDapple);`
  );
};

const barkDiffTex = loadTex('./assets/textures/japanese_cedar_bark_diff.jpg', 3, 7, true);
const barkNorTex = loadTex('./assets/textures/japanese_cedar_bark_nor.jpg', 3, 7, false);
const barkRoughTex = loadTex('./assets/textures/japanese_cedar_bark_rough.jpg', 3, 7, false);

const trunkMat = new THREE.MeshStandardMaterial({
  map: barkDiffTex,
  normalMap: barkNorTex,
  normalScale: new THREE.Vector2(1.85, 1.85),
  roughnessMap: barkRoughTex,
  color: 0xb6a796,
  roughness: 0.94,
  metalness: 0.0,
  envMapIntensity: 0.28,
});

const fallenLogMat = new THREE.MeshStandardMaterial({
  map: barkDiffTex,
  normalMap: barkNorTex,
  normalScale: new THREE.Vector2(1.4, 1.4),
  roughnessMap: barkRoughTex,
  color: 0x7e7562,
  roughness: 0.95,
  metalness: 0.0,
  envMapIntensity: 0.22,
});
fallenLogMat.customProgramCacheKey = () => 'moss-log-v1';
fallenLogMat.onBeforeCompile = (shader) => {
  shader.vertexShader = `varying vec3 vLogLocalNrm;\n` + shader.vertexShader;
  shader.vertexShader = shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
    vLogLocalNrm = normalize(normal);`
  );
  shader.fragmentShader = `varying vec3 vLogLocalNrm;\n` + shader.fragmentShader;
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <map_fragment>',
    `#include <map_fragment>
    float mossMask = smoothstep(0.2, 0.78, vLogLocalNrm.y);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.21, 0.31, 0.13), mossMask * 0.62);`
  );
};

const boulderDiffTex = loadTex('./assets/textures/boulder_01_diff.jpg', 1, 1, true);
const boulderNorTex = loadTex('./assets/textures/boulder_01_nor.jpg', 1, 1, false);
const boulderRoughTex = loadTex('./assets/textures/boulder_01_rough.jpg', 1, 1, false);

const boulderMat = new THREE.MeshStandardMaterial({
  map: boulderDiffTex,
  normalMap: boulderNorTex,
  normalScale: new THREE.Vector2(1.3, 1.3),
  roughnessMap: boulderRoughTex,
  color: 0x9aa296,
  roughness: 0.94,
  metalness: 0.02,
  envMapIntensity: 0.25,
});
boulderMat.customProgramCacheKey = () => 'moss-boulder-v1';
boulderMat.onBeforeCompile = (shader) => {
  shader.vertexShader = `varying vec3 vRockNrm;\n` + shader.vertexShader;
  shader.vertexShader = shader.vertexShader.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
    vRockNrm = normalize(normal);`
  );
  shader.fragmentShader = `varying vec3 vRockNrm;\n` + shader.fragmentShader;
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <map_fragment>',
    `#include <map_fragment>
    float topMoss = smoothstep(0.32, 0.82, vRockNrm.y);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.34, 0.15), topMoss * 0.56);`
  );
};

const stoneMat = new THREE.MeshStandardMaterial({
  map: boulderDiffTex,
  normalMap: boulderNorTex,
  roughnessMap: boulderRoughTex,
  color: 0x9fa39c,
  roughness: 0.92,
  metalness: 0.02,
  envMapIntensity: 0.26,
});

const pineTex = loadTex('./assets/textures/pine_bough.png', 1, 1, true);
const firTex = loadTex('./assets/textures/fir_bough.png', 1, 1, true);
const fernTex = loadTex('./assets/textures/woodland_fern.png', 1, 1, true);
const grassTuftTex = loadTex('./assets/textures/grass_tuft.png', 1, 1, true);
pineTex.wrapS = pineTex.wrapT = THREE.ClampToEdgeWrapping;
firTex.wrapS = firTex.wrapT = THREE.ClampToEdgeWrapping;
fernTex.wrapS = fernTex.wrapT = THREE.ClampToEdgeWrapping;
grassTuftTex.wrapS = grassTuftTex.wrapT = THREE.ClampToEdgeWrapping;

/** Adds GPU wind-sway vertex shader & subsurface sunlight translucency to instanced foliage. */
function applyFoliageWindMat(mat, swayAmp, swayFreq, heightNorm, cacheKey) {
  mat.customProgramCacheKey = () => cacheKey + '-sss';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windTimeUniform;
    shader.uniforms.uSunDir = skyUniforms.uSunDir;
    shader.uniforms.uSunDapple = sunDappleUniform;
    shader.vertexShader =
      `uniform float uWindTime;\nvarying vec3 vFoliageWorldPos;\n` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vec3 wInst = vec3(0.0);
      #ifdef USE_INSTANCING
        wInst = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      #endif
      float swayWeight = clamp(position.y * ${heightNorm.toFixed(4)}, 0.0, 1.0);
      swayWeight *= swayWeight;
      float phase = uWindTime * ${swayFreq.toFixed(2)} + wInst.x * 0.37 + wInst.z * 0.23;
      float gust = sin(phase) + 0.45 * cos(phase * 1.85 + transformed.x * 0.6);
      transformed.x += gust * ${swayAmp.toFixed(4)} * swayWeight;
      transformed.z += cos(phase * 0.82) * ${(swayAmp * 0.55).toFixed(4)} * swayWeight;
      vec4 fWp = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        fWp = instanceMatrix * fWp;
      #endif
      vFoliageWorldPos = (modelMatrix * fWp).xyz;`
    );
    shader.fragmentShader =
      `uniform vec3 uSunDir;\nuniform float uSunDapple;\nvarying vec3 vFoliageWorldPos;\n` +
      shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      `vec3 fViewDir = normalize(cameraPosition - vFoliageWorldPos);
      float sss = pow(clamp(dot(fViewDir, -normalize(uSunDir)), 0.0, 1.0), 2.4);
      gl_FragColor.rgb += gl_FragColor.rgb * vec3(0.45, 0.65, 0.20) * sss * uSunDapple * 0.85;
      #include <dithering_fragment>`
    );
  };
}

const pineCardMat = new THREE.MeshLambertMaterial({
  map: pineTex,
  color: 0xa2b68e,
  alphaTest: 0.44,
  side: THREE.DoubleSide,
});
applyFoliageWindMat(pineCardMat, 0.26, 1.35, 0.06, 'wind-pine-v1');

const firCardMat = new THREE.MeshLambertMaterial({
  map: firTex,
  color: 0x95ac84,
  alphaTest: 0.44,
  side: THREE.DoubleSide,
});
applyFoliageWindMat(firCardMat, 0.22, 1.45, 0.085, 'wind-fir-v1');

const bushMat = new THREE.MeshLambertMaterial({
  map: firTex,
  color: 0x7e976a,
  alphaTest: 0.42,
  side: THREE.DoubleSide,
});
applyFoliageWindMat(bushMat, 0.11, 2.0, 0.72, 'wind-bush-v1');

const fernMat = new THREE.MeshLambertMaterial({
  map: fernTex,
  color: 0xa0b480,
  alphaTest: 0.41,
  side: THREE.DoubleSide,
});
applyFoliageWindMat(fernMat, 0.14, 2.3, 0.55, 'wind-fern-v1');

const grassTuftMat = new THREE.MeshLambertMaterial({
  map: grassTuftTex,
  color: 0x9fb27c,
  alphaTest: 0.41,
  side: THREE.DoubleSide,
});
applyFoliageWindMat(grassTuftMat, 0.15, 2.8, 1.05, 'wind-grass-v1');

const distantTreeMat = new THREE.MeshLambertMaterial({
  map: pineTex,
  color: 0x627762,
  alphaTest: 0.42,
  side: THREE.DoubleSide,
});

const ferrariAoTex = texLoader.load('./assets/models/ferrari_ao_alpha.png');
const shadowDecalMat = new THREE.MeshBasicMaterial({
  map: ferrariAoTex,
  transparent: true,
  depthWrite: false,
  opacity: 0.92,
});
const contactShadowGeo = new THREE.PlaneGeometry(2.55, 5.1);
contactShadowGeo.rotateX(-Math.PI / 2);

// Lightweight Volumetric Sunbeam / Headlight Glow Textures (additive, depthWrite=false)
const lightBeamTex = (() => {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(255, 244, 214, 0.0)');
  g.addColorStop(0.25, 'rgba(255, 244, 214, 0.28)');
  g.addColorStop(1, 'rgba(255, 244, 214, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 128);
  // Horizontal soft falloff
  ctx.globalCompositeOperation = 'destination-in';
  const hg = ctx.createLinearGradient(0, 0, 64, 0);
  hg.addColorStop(0, 'rgba(0,0,0,0)');
  hg.addColorStop(0.5, 'rgba(0,0,0,1)');
  hg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = hg;
  ctx.fillRect(0, 0, 64, 128);
  return new THREE.CanvasTexture(c);
})();

const glowDotTex = (() => {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  g.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
  g.addColorStop(0.4, 'rgba(255, 255, 255, 0.35)');
  g.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();

const sunbeamMat = new THREE.MeshBasicMaterial({
  map: lightBeamTex,
  color: 0xffe6b3,
  transparent: true,
  opacity: 0.24,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  side: THREE.DoubleSide,
});

const sunbeamsGroup = new THREE.Group();
const sunbeamGeo = new THREE.PlaneGeometry(7.2, 30);
for (let i = 0; i < 3; i++) {
  const beam = new THREE.Mesh(sunbeamGeo, sunbeamMat);
  const sideShift = (i % 2 === 0 ? -1 : 1) * (1.8 + i * 1.4);
  beam.position.set(sideShift, 11.2, -18 - i * 32);
  beam.rotation.set(0.14, 0.26, -0.44);
  sunbeamsGroup.add(beam);
}
scene.add(sunbeamsGroup);

// Floating forest pollen / sunlight motes in canopy shafts (1 draw call)
const POLLEN_COUNT = 32;
const pollenPositions = new Float32Array(POLLEN_COUNT * 3);
const pollenSeeds = [];
for (let i = 0; i < POLLEN_COUNT; i++) {
  const px = (Math.random() - 0.5) * 18;
  const py = 0.8 + Math.random() * 5.2;
  const pz = -3 - Math.random() * 48;
  pollenPositions[i * 3] = px;
  pollenPositions[i * 3 + 1] = py;
  pollenPositions[i * 3 + 2] = pz;
  pollenSeeds.push({ x: px, y: py, z: pz, phase: Math.random() * Math.PI * 2 });
}
const pollenGeo = new THREE.BufferGeometry();
pollenGeo.setAttribute('position', new THREE.BufferAttribute(pollenPositions, 3));
const pollenMat = new THREE.PointsMaterial({
  map: glowDotTex,
  color: 0xfff1c9,
  size: 0.16,
  transparent: true,
  opacity: 0.42,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
});
const pollenPoints = new THREE.Points(pollenGeo, pollenMat);
pollenPoints.frustumCulled = false;
scene.add(pollenPoints);

const headBeamMat = new THREE.MeshBasicMaterial({
  map: lightBeamTex,
  color: 0xfff5db,
  transparent: true,
  opacity: 0.05,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  side: THREE.DoubleSide,
});
const tailGlowMat = new THREE.SpriteMaterial({
  map: glowDotTex,
  color: 0xff2233,
  transparent: true,
  opacity: 0.45,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
});

// Soft drifting storm/sky clouds texture + pool
const cloudTex = (() => {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d');
  for (const [cx, cy, r, a] of [
    [36, 38, 22, 0.55],
    [62, 28, 26, 0.72],
    [90, 36, 22, 0.55],
    [52, 42, 20, 0.5],
    [76, 42, 20, 0.5],
  ]) {
    const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 64);
  }
  return new THREE.CanvasTexture(c);
})();

const cloudMat = new THREE.SpriteMaterial({
  map: cloudTex,
  color: 0xe4eae6,
  transparent: true,
  opacity: 0.55,
  depthWrite: false,
});

const cloudsGroup = new THREE.Group();
const cloudItems = [];
for (let i = 0; i < 6; i++) {
  const sp = new THREE.Sprite(cloudMat);
  const x = (Math.random() - 0.5) * 84;
  const y = 21 + (i % 3) * 3.5;
  const z = -26 - i * 24;
  const w = 28 + (i % 3) * 10;
  sp.position.set(x, y, z);
  sp.scale.set(w, w * 0.48, 1);
  cloudsGroup.add(sp);
  cloudItems.push({ sprite: sp, speed: 1.2 + (i % 3) * 0.5 });
}
scene.add(cloudsGroup);

// Forked 3D Lightning Bolt (LineSegments) + Flash state
const boltPositions = new Float32Array(28 * 6); // up to 28 segments
const boltGeo = new THREE.BufferGeometry();
boltGeo.setAttribute('position', new THREE.BufferAttribute(boltPositions, 3));
const boltMat = new THREE.LineBasicMaterial({
  color: 0xdff2ff,
  transparent: true,
  opacity: 0,
  blending: THREE.AdditiveBlending,
});
const lightningBolt = new THREE.LineSegments(boltGeo, boltMat);
lightningBolt.frustumCulled = false;
scene.add(lightningBolt);

function rebuildLightningBolt(originX, topY, zPos) {
  let seg = 0;
  let cx = originX;
  let cy = topY;
  const steps = 11;
  const stepY = (topY - 3) / steps;
  for (let i = 0; i < steps && seg < 27; i++) {
    const nx = cx + (Math.random() - 0.5) * 4.2;
    const ny = cy - stepY;
    const idx = seg * 6;
    boltPositions[idx] = cx;
    boltPositions[idx + 1] = cy;
    boltPositions[idx + 2] = zPos;
    boltPositions[idx + 3] = nx;
    boltPositions[idx + 4] = ny;
    boltPositions[idx + 5] = zPos + (Math.random() - 0.5) * 1.5;
    seg++;

    // Occasional jagged fork branch
    if (i > 1 && i < 8 && Math.random() > 0.48 && seg < 26) {
      const bx1 = nx + (Math.random() - 0.5) * 5.5;
      const by1 = ny - stepY * 1.1;
      const bIdx = seg * 6;
      boltPositions[bIdx] = nx;
      boltPositions[bIdx + 1] = ny;
      boltPositions[bIdx + 2] = zPos;
      boltPositions[bIdx + 3] = bx1;
      boltPositions[bIdx + 4] = by1;
      boltPositions[bIdx + 5] = zPos;
      seg++;
    }
    cx = nx;
    cy = ny;
  }
  boltGeo.setDrawRange(0, seg * 2);
  boltGeo.attributes.position.needsUpdate = true;
}

/** Creates a 3D curved pine bough geometry anchored at stem (0,0,0), arching out along +Z. */
function createCurvedBoughGeo(width, length) {
  const geo = new THREE.PlaneGeometry(width, length, 2, 1);
  geo.translate(0, length * 0.5, 0);
  geo.rotateX(Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const t = z / length;
    const archY = Math.sin(t * Math.PI) * 0.42 - t * t * 0.72;
    const cupY = -Math.abs(x) * 0.14;
    pos.setY(i, archY + cupY);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Creates an outward-arching fern frond plane anchored at base (0,0,0). */
function createCurvedFernGeo(width, height) {
  const geo = new THREE.PlaneGeometry(width, height, 1, 2);
  geo.translate(0, height * 0.5, 0);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = y / height;
    pos.setZ(i, t * t * 0.38);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Creates a flared, S-curved tree trunk with visible angled bark stub limbs. */
function createTreeTrunkGeo(topR, bottomR, height, branchCount = 4) {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(topR, bottomR, height, 7, 5);
  trunk.translate(0, height * 0.5, 0);
  const pos = trunk.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = y / height;
    const flare = t < 0.16 ? 1 + Math.pow(1 - t / 0.16, 2) * 0.45 : 1;
    const bendX = Math.sin(t * Math.PI * 1.15) * (height > 15 ? 0.22 : 0.34);
    const bendZ = Math.cos(t * Math.PI * 0.85) * 0.12 - 0.12;
    pos.setXYZ(i, x * flare + bendX, y, z * flare + bendZ);
  }
  trunk.computeVertexNormals();
  parts.push(trunk);

  const obj = new THREE.Object3D();
  for (let b = 0; b < branchCount; b++) {
    const t = 0.36 + (b / Math.max(1, branchCount)) * 0.42;
    const limbLen = height * (0.14 - t * 0.06);
    const limbR = bottomR * (0.22 - t * 0.08);
    const limb = new THREE.CylinderGeometry(limbR * 0.4, limbR, limbLen, 5, 1);
    limb.translate(0, limbLen * 0.5, 0);
    const yaw = b * 2.35 + (b % 2) * 0.7;
    obj.position.set(Math.sin(t * Math.PI * 1.15) * 0.18, height * t, 0);
    obj.rotation.set(0.75 + (b % 2) * 0.18, yaw, 0);
    obj.scale.setScalar(1);
    obj.updateMatrix();
    limb.applyMatrix4(obj.matrix);
    parts.push(limb);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return merged;
}

/** Merges irregular boughs + crown spires of one tree into 1 BufferGeometry for GPU Instancing. */
function buildMergedCanopyGeometry(isGiant) {
  const baseLarge = createCurvedBoughGeo(isGiant ? 5.2 : 4.4, isGiant ? 5.1 : 4.2);
  const baseSmall = createCurvedBoughGeo(isGiant ? 3.8 : 3.2, isGiant ? 3.9 : 3.3);
  const parts = [];
  const obj = new THREE.Object3D();

  const crownH = isGiant ? 17.8 : 11.9;
  for (let s = 0; s < 2; s++) {
    const g = baseSmall.clone();
    obj.position.set(0, crownH - 1.1, 0);
    obj.rotation.set(-Math.PI * 0.48, s * Math.PI * 0.5 + 0.3, 0);
    obj.scale.setScalar(isGiant ? 0.88 : 0.76);
    obj.updateMatrix();
    g.applyMatrix4(obj.matrix);
    parts.push(g);
  }

  const startY = isGiant ? 3.9 : 1.6;
  const whorls = isGiant ? 5 : 4;
  const stepY = isGiant ? 3.05 : 2.55;
  for (let w = 0; w < whorls; w++) {
    const yPos = startY + w * stepY;
    const bScale = (isGiant ? 1.28 : 1.08) - w * (isGiant ? 0.14 : 0.16);
    const branchesInWhorl = w < 2 ? 3 : 4;
    const srcGeo = w > (isGiant ? 2 : 1) ? baseSmall : baseLarge;
    for (let b = 0; b < branchesInWhorl; b++) {
      const angle = (b / branchesInWhorl) * Math.PI * 2 + w * 0.92;
      const rOff = isGiant ? 0.28 : 0.16;
      obj.position.set(Math.sin(angle) * rOff, yPos + (b % 2) * 0.18, Math.cos(angle) * rOff);
      obj.rotation.set((isGiant ? 0.04 : 0.12) + (w % 2) * 0.13, angle, (b % 2 === 0 ? 1 : -1) * 0.17);
      obj.scale.setScalar(Math.max(0.52, bScale + ((b + w) % 3 - 1) * 0.08));
      obj.updateMatrix();
      const g = srcGeo.clone();
      g.applyMatrix4(obj.matrix);
      parts.push(g);
    }
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  baseLarge.dispose();
  baseSmall.dispose();
  return merged;
}

/** Merges 4 outward-angled curved fern fronds into 1 single BufferGeometry. */
function buildMergedFernGeometry() {
  const base = createCurvedFernGeo(2.35, 1.85);
  const parts = [];
  const obj = new THREE.Object3D();
  for (let c = 0; c < 4; c++) {
    obj.position.set(0, 0, 0);
    obj.rotation.set(0.32, (c * Math.PI) / 2, 0);
    obj.scale.setScalar(1);
    obj.updateMatrix();
    const g = base.clone();
    g.applyMatrix4(obj.matrix);
    parts.push(g);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  base.dispose();
  return merged;
}

/** Merges 3 angled wild grass planes into 1 BufferGeometry. */
function buildMergedGrassGeometry() {
  const base = createCurvedFernGeo(1.15, 0.95);
  const parts = [];
  const obj = new THREE.Object3D();
  for (let c = 0; c < 3; c++) {
    obj.position.set(0, 0, 0);
    obj.rotation.set(0.16, (c * Math.PI) / 3, 0);
    obj.scale.setScalar(1);
    obj.updateMatrix();
    const g = base.clone();
    g.applyMatrix4(obj.matrix);
    parts.push(g);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  base.dispose();
  return merged;
}

/** Low-mid leafy woodland thicket bridging ground ferns to tree canopies. */
function buildMergedBushGeometry() {
  const base = createCurvedFernGeo(1.8, 1.35);
  const parts = [];
  const obj = new THREE.Object3D();
  for (let c = 0; c < 5; c++) {
    const a = (c / 5) * Math.PI * 2;
    obj.position.set(Math.sin(a) * 0.22, 0, Math.cos(a) * 0.22);
    obj.rotation.set(0.45 + (c % 2) * 0.14, a, 0);
    obj.scale.setScalar(0.85 + (c % 2) * 0.2);
    obj.updateMatrix();
    const g = base.clone();
    g.applyMatrix4(obj.matrix);
    parts.push(g);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  base.dispose();
  return merged;
}

/** Craggy noise-displaced woodland boulder with flattened seating base. */
function createOrganicBoulderGeo() {
  const geo = new THREE.IcosahedronGeometry(0.78, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = 1 + Math.sin(x * 3.7 + y * 2.9) * 0.22 + Math.cos(z * 4.3 - x * 2.1) * 0.18;
    pos.setXYZ(i, x * n, Math.max(-0.34, y * n * 0.85), z * n);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Compact 3-stone gravel edge cluster for crisp roadside imperfections. */
function createStoneClusterGeo() {
  const parts = [];
  const base = new THREE.IcosahedronGeometry(0.16, 0);
  const offsets = [
    [-0.18, -0.02, 0.08, 1.15, 0.65, 1.0],
    [0.14, -0.03, -0.09, 0.88, 0.58, 1.12],
    [0.02, -0.04, 0.16, 0.72, 0.52, 0.78],
  ];
  const obj = new THREE.Object3D();
  for (const [ox, oy, oz, sx, sy, sz] of offsets) {
    const g = base.clone();
    obj.position.set(ox, oy, oz);
    obj.rotation.set(ox * 4, oz * 7, 0);
    obj.scale.set(sx, sy, sz);
    obj.updateMatrix();
    g.applyMatrix4(obj.matrix);
    parts.push(g);
  }
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  base.dispose();
  return merged;
}

/** Fallen mossy timber log with broken branch stub. */
function createFallenLogGeo() {
  const parts = [];
  const main = new THREE.CylinderGeometry(0.21, 0.28, 3.4, 7, 2);
  main.rotateZ(Math.PI * 0.5);
  const stub = new THREE.CylinderGeometry(0.06, 0.11, 0.68, 5, 1);
  stub.translate(0, 0.34, 0);
  stub.rotateZ(-0.58);
  stub.rotateY(0.4);
  stub.translate(0.55, 0.08, 0.05);
  parts.push(main, stub);
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  merged.computeVertexNormals();
  return merged;
}

/** Ultra-light 4-triangle distant pine ridge silhouette LOD card for deep horizon forest depth. */
function createDistantTreeLodGeo() {
  const p1 = new THREE.PlaneGeometry(11.5, 18.0);
  p1.translate(0, 8.8, 0);
  const p2 = p1.clone();
  p2.rotateY(Math.PI * 0.5);
  const merged = mergeGeometries([p1, p2], false);
  p1.dispose();
  p2.dispose();
  return merged;
}

const redwoodTrunkGeo = createTreeTrunkGeo(0.18, 0.58, 18.5, 4);
const spruceTrunkGeo = createTreeTrunkGeo(0.14, 0.39, 12.6, 4);
const mergedGiantCanopyGeo = buildMergedCanopyGeometry(true);
const mergedSpruceCanopyGeo = buildMergedCanopyGeometry(false);
const mergedBushGeo = buildMergedBushGeometry();
const mergedFernGeo = buildMergedFernGeometry();
const mergedGrassGeo = buildMergedGrassGeometry();
const boulderGeo = createOrganicBoulderGeo();
const stoneClusterGeo = createStoneClusterGeo();
const fallenLogGeo = createFallenLogGeo();
const distantTreeLodGeo = createDistantTreeLodGeo();

// Mountain Village Materials & Geometries (Cabins, Wooden Fences, Street Lamps, Turn Signs)
const cabinRoofMat = new THREE.MeshStandardMaterial({
  color: 0x3f2e26,
  roughness: 0.9,
  metalness: 0.04,
});
const cabinWindowMat = new THREE.MeshStandardMaterial({
  color: 0xffd584,
  emissive: 0xff9b28,
  emissiveIntensity: 0.5,
  roughness: 0.2,
});
const lampBulbMat = new THREE.MeshStandardMaterial({
  color: 0xfff1cc,
  emissive: 0xffb84d,
  emissiveIntensity: 0.7,
  roughness: 0.2,
});
const signTex = (() => {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#eab308';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#18181b';
  ctx.lineWidth = 10;
  ctx.strokeRect(6, 6, 116, 116);
  ctx.beginPath();
  ctx.moveTo(42, 26);
  ctx.lineTo(86, 64);
  ctx.lineTo(42, 102);
  ctx.lineWidth = 18;
  ctx.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const signMat = new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.55, metalness: 0.1 });

/** Split-rail alpine wooden roadside fence (2 posts + 2 rails, 3.8m span). */
function createWoodenFenceGeo() {
  const parts = [];
  const p1 = new THREE.BoxGeometry(0.14, 1.05, 0.14);
  p1.translate(0, 0.52, -1.75);
  const p2 = new THREE.BoxGeometry(0.14, 1.05, 0.14);
  p2.translate(0, 0.52, 1.75);
  const r1 = new THREE.BoxGeometry(0.08, 0.12, 3.85);
  r1.translate(0, 0.82, 0);
  const r2 = new THREE.BoxGeometry(0.08, 0.12, 3.85);
  r2.translate(0, 0.45, 0);
  parts.push(p1, p2, r1, r2);
  const m = mergeGeometries(parts, false);
  for (const g of parts) g.dispose();
  return m;
}

/** Cozy alpine timber chalet split into body, pitched roof, and glowing window panes. */
function createCabinGeos() {
  const bodyParts = [];
  const walls = new THREE.BoxGeometry(4.6, 2.7, 3.8);
  walls.translate(0, 1.35, 0);
  const chimney = new THREE.BoxGeometry(0.65, 4.1, 0.65);
  chimney.translate(1.5, 2.05, -1.1);
  const porchPostL = new THREE.BoxGeometry(0.18, 2.5, 0.18);
  porchPostL.translate(-1.9, 1.25, 2.35);
  const porchPostR = new THREE.BoxGeometry(0.18, 2.5, 0.18);
  porchPostR.translate(1.9, 1.25, 2.35);
  bodyParts.push(walls, chimney, porchPostL, porchPostR);
  const bodyGeo = mergeGeometries(bodyParts, false);
  for (const g of bodyParts) g.dispose();

  // Pitched alpine gable roof
  const roofShape = new THREE.Shape();
  roofShape.moveTo(-2.75, 0);
  roofShape.lineTo(0, 1.65);
  roofShape.lineTo(2.75, 0);
  roofShape.lineTo(2.55, -0.15);
  roofShape.lineTo(0, 1.38);
  roofShape.lineTo(-2.55, -0.15);
  roofShape.closePath();
  const roofGeo = new THREE.ExtrudeGeometry(roofShape, { depth: 4.9, bevelEnabled: false });
  roofGeo.translate(0, 2.65, -2.15);

  const winParts = [];
  const wFrontL = new THREE.BoxGeometry(0.85, 0.85, 0.08);
  wFrontL.translate(-1.1, 1.45, 1.92);
  const wFrontR = new THREE.BoxGeometry(0.85, 0.85, 0.08);
  wFrontR.translate(1.1, 1.45, 1.92);
  const wSideL = new THREE.BoxGeometry(0.08, 0.85, 0.95);
  wSideL.translate(-2.32, 1.45, 0);
  const wSideR = new THREE.BoxGeometry(0.08, 0.85, 0.95);
  wSideR.translate(2.32, 1.45, 0);
  winParts.push(wFrontL, wFrontR, wSideL, wSideR);
  const windowGeo = mergeGeometries(winParts, false);
  for (const g of winParts) g.dispose();

  return { bodyGeo, roofGeo, windowGeo };
}

function createLampGeos() {
  const postParts = [];
  const pole = new THREE.CylinderGeometry(0.08, 0.12, 4.4, 6);
  pole.translate(0, 2.2, 0);
  const arm = new THREE.BoxGeometry(0.95, 0.1, 0.1);
  arm.translate(0.42, 4.3, 0);
  postParts.push(pole, arm);
  const postGeo = mergeGeometries(postParts, false);
  for (const g of postParts) g.dispose();
  const bulbGeo = new THREE.BoxGeometry(0.28, 0.34, 0.28);
  bulbGeo.translate(0.85, 4.1, 0);
  return { postGeo, bulbGeo };
}

function createSignGeo() {
  const board = new THREE.BoxGeometry(0.85, 0.85, 0.08);
  board.translate(0, 1.65, 0);
  const post = new THREE.CylinderGeometry(0.045, 0.055, 1.5, 6);
  post.translate(0, 0.75, -0.02);
  const uv = post.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.03, 0.03);
  const m = mergeGeometries([board, post], false);
  board.dispose();
  post.dispose();
  return m;
}

const fenceGeo = createWoodenFenceGeo();
const { bodyGeo: cabinBodyGeo, roofGeo: cabinRoofGeo, windowGeo: cabinWindowGeo } = createCabinGeos();
const { postGeo: lampPostGeo, bulbGeo: lampBulbGeo } = createLampGeos();
const signGeo = createSignGeo();

// Global GPU InstancedMeshes for the multi-layered forest & mountain village props
const GIANT_TREES_PER_SEG = 14;
const SPRUCE_TREES_PER_SEG = 12;
const DISTANT_TREES_PER_SEG = 14;
const BUSHES_PER_SEG = 20;
const FERNS_PER_SEG = 42;
const GRASS_PER_SEG = 52;
const BOULDERS_PER_SEG = 6;
const STONES_PER_SEG = 16;
const LOGS_PER_SEG = 3;
const FENCES_PER_SEG = 10;
const CABINS_PER_SEG = 3;
const LAMPS_PER_SEG = 4;
const SIGNS_PER_SEG = 2;

const TOTAL_GIANTS = NUM_SEGMENTS * GIANT_TREES_PER_SEG;
const TOTAL_SPRUCES = NUM_SEGMENTS * SPRUCE_TREES_PER_SEG;
const TOTAL_DISTANT = NUM_SEGMENTS * DISTANT_TREES_PER_SEG;
const TOTAL_BUSHES = NUM_SEGMENTS * BUSHES_PER_SEG;
const TOTAL_FERNS = NUM_SEGMENTS * FERNS_PER_SEG;
const TOTAL_GRASS = NUM_SEGMENTS * GRASS_PER_SEG;
const TOTAL_BOULDERS = NUM_SEGMENTS * BOULDERS_PER_SEG;
const TOTAL_STONES = NUM_SEGMENTS * STONES_PER_SEG;
const TOTAL_LOGS = NUM_SEGMENTS * LOGS_PER_SEG;
const TOTAL_FENCES = NUM_SEGMENTS * FENCES_PER_SEG;
const TOTAL_CABINS = NUM_SEGMENTS * CABINS_PER_SEG;
const TOTAL_LAMPS = NUM_SEGMENTS * LAMPS_PER_SEG;
const TOTAL_SIGNS = NUM_SEGMENTS * SIGNS_PER_SEG;

function makeInstanced(geo, mat, count, castShadow, receiveShadow) {
  const m = new THREE.InstancedMesh(geo, mat, count);
  m.castShadow = castShadow;
  m.receiveShadow = receiveShadow;
  m.frustumCulled = false;
  return m;
}

const trunkInstMesh = makeInstanced(redwoodTrunkGeo, trunkMat, TOTAL_GIANTS, true, true);
const pineInstMesh = makeInstanced(mergedGiantCanopyGeo, pineCardMat, TOTAL_GIANTS, false, false);
const spruceTrunkInstMesh = makeInstanced(spruceTrunkGeo, trunkMat, TOTAL_SPRUCES, false, true);
const firInstMesh = makeInstanced(mergedSpruceCanopyGeo, firCardMat, TOTAL_SPRUCES, false, false);
const distantTreeInstMesh = makeInstanced(distantTreeLodGeo, distantTreeMat, TOTAL_DISTANT, false, false);
const bushInstMesh = makeInstanced(mergedBushGeo, bushMat, TOTAL_BUSHES, false, false);
const fernInstMesh = makeInstanced(mergedFernGeo, fernMat, TOTAL_FERNS, false, false);
const grassInstMesh = makeInstanced(mergedGrassGeo, grassTuftMat, TOTAL_GRASS, false, false);
const boulderInstMesh = makeInstanced(boulderGeo, boulderMat, TOTAL_BOULDERS, false, true);
const stoneInstMesh = makeInstanced(stoneClusterGeo, stoneMat, TOTAL_STONES, false, true);
const fallenLogInstMesh = makeInstanced(fallenLogGeo, fallenLogMat, TOTAL_LOGS, false, true);
const fenceInstMesh = makeInstanced(fenceGeo, trunkMat, TOTAL_FENCES, false, true);
const cabinBodyInstMesh = makeInstanced(cabinBodyGeo, trunkMat, TOTAL_CABINS, false, true);
const cabinRoofInstMesh = makeInstanced(cabinRoofGeo, cabinRoofMat, TOTAL_CABINS, false, true);
const cabinWinInstMesh = makeInstanced(cabinWindowGeo, cabinWindowMat, TOTAL_CABINS, false, false);
const lampPostInstMesh = makeInstanced(lampPostGeo, trunkMat, TOTAL_LAMPS, false, true);
const lampBulbInstMesh = makeInstanced(lampBulbGeo, lampBulbMat, TOTAL_LAMPS, false, false);
const signInstMesh = makeInstanced(signGeo, signMat, TOTAL_SIGNS, false, true);

scene.add(
  trunkInstMesh,
  pineInstMesh,
  spruceTrunkInstMesh,
  firInstMesh,
  distantTreeInstMesh,
  bushInstMesh,
  fernInstMesh,
  grassInstMesh,
  boulderInstMesh,
  stoneInstMesh,
  fallenLogInstMesh,
  fenceInstMesh,
  cabinBodyInstMesh,
  cabinRoofInstMesh,
  cabinWinInstMesh,
  lampPostInstMesh,
  lampBulbInstMesh,
  signInstMesh
);

const dummyObj = new THREE.Object3D();

/** Sculpted ExtrudeGeometry coupe silhouette (instant placeholder before GLB finishes loading). */
function createCarMesh(bodyColor) {
  const group = new THREE.Group();
  group.rotation.order = 'YXZ';
  const bodyGroup = new THREE.Group();
  const fallbackWheelsGroup = new THREE.Group();
  group.add(bodyGroup, fallbackWheelsGroup);

  const contactShadow = new THREE.Mesh(contactShadowGeo, shadowDecalMat);
  contactShadow.position.y = 0.04;
  group.add(contactShadow);

  const wheels = [];
  const wheelSteerHolders = [];
  const frontWheelPivots = [];

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: bodyColor,
    roughness: 0.13,
    metalness: 0.78,
    clearcoat: 1.0,
    clearcoatRoughness: 0.025,
    envMapIntensity: 1.3,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0d151c,
    roughness: 0.04,
    metalness: 0.12,
    clearcoat: 1.0,
    ior: 1.5,
    envMapIntensity: 1.4,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x181a1f, roughness: 0.65, metalness: 0.3 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x151618, roughness: 0.88 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xdbe2ea, roughness: 0.18, metalness: 0.9 });

  // Sculpted sports car side silhouette extruded cleanly (no box primitives)
  const profile = new THREE.Shape();
  profile.moveTo(-2.08, 0.28);
  profile.lineTo(-2.05, 0.56);
  profile.quadraticCurveTo(-1.7, 0.74, -0.9, 0.78);
  profile.lineTo(-0.35, 1.15);
  profile.quadraticCurveTo(0.3, 1.21, 1.25, 0.86);
  profile.lineTo(2.05, 0.8);
  profile.lineTo(2.08, 0.3);
  profile.closePath();

  const bodyGeo = new THREE.ExtrudeGeometry(profile, {
    depth: 1.76,
    bevelEnabled: true,
    bevelThickness: 0.1,
    bevelSize: 0.08,
    bevelSegments: 2,
  });
  bodyGeo.center();
  bodyGeo.rotateY(-Math.PI / 2);
  const chassis = new THREE.Mesh(bodyGeo, bodyMat);
  chassis.position.y = 0.72;
  chassis.castShadow = true;
  chassis.receiveShadow = true;
  bodyGroup.add(chassis);

  const canopyGeo = new THREE.CylinderGeometry(0.65, 0.76, 1.5, 12, 1, false, 0, Math.PI);
  canopyGeo.rotateZ(Math.PI / 2);
  canopyGeo.scale(1.0, 0.52, 1.35);
  const cabin = new THREE.Mesh(canopyGeo, glassMat);
  cabin.position.set(0, 0.96, 0.14);
  bodyGroup.add(cabin);

  const wingGeo = new THREE.CylinderGeometry(0.08, 0.12, 1.76, 8);
  wingGeo.rotateZ(Math.PI / 2);
  wingGeo.scale(1, 0.35, 2.2);
  const wing = new THREE.Mesh(wingGeo, trimMat);
  wing.position.set(0, 0.94, 1.88);
  bodyGroup.add(wing);

  const headMat = new THREE.MeshStandardMaterial({ color: 0xfff8e6, emissive: 0xffe4b5, emissiveIntensity: 1.4 });
  const tailMat = new THREE.MeshStandardMaterial({ color: 0xff1e2d, emissive: 0xff1e2d, emissiveIntensity: 1.6 });
  const lampGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.08, 10);
  lampGeo.rotateX(Math.PI / 2);
  for (const sx of [-0.66, 0.66]) {
    const hl = new THREE.Mesh(lampGeo, headMat);
    hl.position.set(sx, 0.58, -2.06);
    bodyGroup.add(hl);
    const tl = new THREE.Mesh(lampGeo, tailMat);
    tl.position.set(sx, 0.66, 2.07);
    bodyGroup.add(tl);
  }

  const wheelGeo = new THREE.CylinderGeometry(0.37, 0.37, 0.28, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.3, 12);
  rimGeo.rotateZ(Math.PI / 2);

  for (const [wx, wy, wz, isFront] of [
    [-0.96, 0.37, -1.28, true],
    [0.96, 0.37, -1.28, true],
    [-0.96, 0.37, 1.28, false],
    [0.96, 0.37, 1.28, false],
  ]) {
    const steerPivot = new THREE.Group();
    steerPivot.position.set(wx, wy, wz);
    steerPivot.userData.baseY = wy;
    const wSpin = new THREE.Group();
    const tire = new THREE.Mesh(wheelGeo, tireMat);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    wSpin.add(tire, rim);
    steerPivot.add(wSpin);
    fallbackWheelsGroup.add(steerPivot);
    wheels.push(wSpin);
    wheelSteerHolders.push(steerPivot);
    if (isFront) frontWheelPivots.push(steerPivot);
  }

  return { group, bodyGroup, fallbackWheelsGroup, wheels, wheelSteerHolders, frontWheelPivots, steeringWheel: null, cockpitEye: { x: -0.34, y: 0.98, z: 0.05 } };
}

const TERRAIN_X_COLS = [-55, -36, -23, -15, -10.5, -7.4, -5.5, -4.3, 4.3, 5.5, 7.4, 10.5, 15, 23, 36, 55];
const tempInstColor = new THREE.Color();

/** Unified ground & forest bank elevation helper shared by terrain mesh and every forest prop. */
function getTerrainOffsetY(bx, wz) {
  const absX = Math.abs(bx);
  if (absX <= 4.35) {
    return -0.26 + Math.max(0, absX - 2.0) * 0.04;
  }
  if (absX <= 5.65) {
    const t = (absX - 4.35) / 1.3;
    return -0.17 + Math.sin(t * Math.PI) * -0.05;
  }
  const distOut = absX - 5.65;
  const undulation = Math.sin(wz * 0.11 + bx * 0.16) * 0.28 + Math.cos(wz * 0.23 - bx * 0.13) * 0.14;
  return Math.min(3.6, distOut * 0.11) - 0.17 + undulation;
}

function flushInstSlice(instMesh, startIdx, count) {
  instMesh.instanceMatrix.addUpdateRange(startIdx * 16, count * 16);
  instMesh.instanceMatrix.needsUpdate = true;
}

function segHash(a, b, c) {
  const v = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

/** Builds one road+ground segment and precomputes diverse organic prop layouts for its InstancedMesh slices. */
function createForestSegment(segIndex) {
  const group = new THREE.Group();

  const roadGeo = new THREE.PlaneGeometry(ROAD_WIDTH + 1.4, SEGMENT_LEN, 6, 12);
  roadGeo.rotateX(-Math.PI / 2);
  const roadBasePos = Float32Array.from(roadGeo.attributes.position.array);
  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  const floorGeo = new THREE.PlaneGeometry(110, SEGMENT_LEN, 15, 12);
  floorGeo.rotateX(-Math.PI / 2);
  const fPosAttr = floorGeo.attributes.position;
  const fUvAttr = floorGeo.attributes.uv;
  for (let i = 0; i < fPosAttr.count; i++) {
    const col = i % TERRAIN_X_COLS.length;
    const xCoord = TERRAIN_X_COLS[col];
    fPosAttr.setX(i, xCoord);
    fUvAttr.setX(i, (xCoord + 55) / 110);
  }
  const floorBasePos = Float32Array.from(fPosAttr.array);
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  // 1) Towering Redwood / Pine Giants (cluster-varied lateral gaps + organic tilt)
  const giants = [];
  for (let i = 0; i < GIANT_TREES_PER_SEG; i++) {
    const idx = segIndex * GIANT_TREES_PER_SEG + i;
    const s1 = segHash(segIndex, i, 1.1);
    const s2 = segHash(segIndex, i, 2.3);
    const s3 = segHash(segIndex, i, 3.7);
    const side = (i + (s3 > 0.7 ? 1 : 0)) % 2 === 0 ? -1 : 1;
    const grooveBand = i % 3 === 0 ? 6.5 + s1 * 3.2 : 9.4 + s1 * 9.5;
    giants.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + ((i + s2 * 0.85) / GIANT_TREES_PER_SEG) * SEGMENT_LEN,
      lateral: side * grooveBand,
      rotX: (s1 - 0.5) * 0.06,
      rotY: s2 * Math.PI * 2,
      rotZ: (s3 - 0.5) * 0.06,
      scaleX: 0.82 + s2 * 0.44,
      scaleY: 0.84 + s1 * 0.42,
    });
    trunkInstMesh.setColorAt(idx, tempInstColor.setHSL(0.08 + s3 * 0.03, 0.14, 0.65 + s1 * 0.25));
    pineInstMesh.setColorAt(idx, tempInstColor.setHSL(0.24 + s2 * 0.06, 0.28 + s1 * 0.12, 0.62 + s3 * 0.26));
  }

  // 2) Shorter Dense Conical Firs & Spruces filling clearings between giant trunks
  const spruces = [];
  for (let i = 0; i < SPRUCE_TREES_PER_SEG; i++) {
    const idx = segIndex * SPRUCE_TREES_PER_SEG + i;
    const s1 = segHash(segIndex, i, 5.1);
    const s2 = segHash(segIndex, i, 6.4);
    const s3 = segHash(segIndex, i, 7.9);
    const side = i % 2 === 0 ? -1 : 1;
    spruces.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + ((i + 0.35 + s1 * 0.65) / SPRUCE_TREES_PER_SEG) * SEGMENT_LEN,
      lateral: side * (7.0 + s2 * 10.5),
      rotX: (s1 - 0.5) * 0.055,
      rotY: s3 * Math.PI * 2,
      rotZ: (s2 - 0.5) * 0.055,
      scaleX: 0.74 + s1 * 0.42,
      scaleY: 0.68 + s2 * 0.48,
    });
    spruceTrunkInstMesh.setColorAt(idx, tempInstColor.setHSL(0.07 + s1 * 0.03, 0.16, 0.58 + s2 * 0.25));
    firInstMesh.setColorAt(idx, tempInstColor.setHSL(0.26 + s3 * 0.05, 0.25 + s2 * 0.12, 0.56 + s1 * 0.28));
  }

  // 3) Distant Deep-Forest Ridge Silhouettes (ultra-cheap 4-tri LOD backdrop)
  const distantTrees = [];
  for (let i = 0; i < DISTANT_TREES_PER_SEG; i++) {
    const idx = segIndex * DISTANT_TREES_PER_SEG + i;
    const s1 = segHash(segIndex, i, 9.2);
    const s2 = segHash(segIndex, i, 10.7);
    const side = i % 2 === 0 ? -1 : 1;
    distantTrees.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + ((i + s1 * 0.8) / DISTANT_TREES_PER_SEG) * SEGMENT_LEN,
      lateral: side * (19.5 + s2 * 24.5),
      rotY: s1 * Math.PI * 2,
      scaleX: 0.9 + s2 * 0.55,
      scaleY: 0.85 + s1 * 0.55,
    });
    distantTreeInstMesh.setColorAt(idx, tempInstColor.setHSL(0.28 + s1 * 0.04, 0.16, 0.48 + s2 * 0.22));
  }

  // 4) Low Woodland Shrubs & Bushes bridging floor vegetation up to lower tree limbs
  const bushes = [];
  for (let i = 0; i < BUSHES_PER_SEG; i++) {
    const idx = segIndex * BUSHES_PER_SEG + i;
    const s1 = segHash(segIndex, i, 11.3);
    const s2 = segHash(segIndex, i, 12.8);
    const side = i % 2 === 0 ? -1 : 1;
    bushes.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + ((i + s1 * 0.8) / BUSHES_PER_SEG) * SEGMENT_LEN,
      lateral: side * (5.3 + s2 * 7.6),
      rotY: s1 * Math.PI * 2,
      scale: 0.72 + s2 * 0.65,
    });
    bushInstMesh.setColorAt(idx, tempInstColor.setHSL(0.24 + s2 * 0.05, 0.30, 0.66 + s1 * 0.24));
  }

  // 5) Woodland Ferns clustered organically along embankments
  const ferns = [];
  for (let i = 0; i < FERNS_PER_SEG; i++) {
    const idx = segIndex * FERNS_PER_SEG + i;
    const s1 = segHash(segIndex, i, 14.1);
    const s2 = segHash(segIndex, i, 15.6);
    const side = i % 2 === 0 ? -1 : 1;
    ferns.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + ((i + s1 * 0.9) / FERNS_PER_SEG) * SEGMENT_LEN,
      lateral: side * (ROAD_WIDTH / 2 + 0.05 + s2 * 6.8),
      rotY: s2 * Math.PI * 2,
      scale: 0.78 + s1 * 0.95,
    });
    fernInstMesh.setColorAt(idx, tempInstColor.setHSL(0.22 + s1 * 0.06, 0.34, 0.70 + s2 * 0.24));
  }

  // 6) Wild Roadside Grasses & Sedges hugging unpaved track shoulders
  const grass = [];
  for (let i = 0; i < GRASS_PER_SEG; i++) {
    const idx = segIndex * GRASS_PER_SEG + i;
    const s1 = segHash(segIndex, i, 17.4);
    const s2 = segHash(segIndex, i, 18.9);
    const side = i % 2 === 0 ? -1 : 1;
    grass.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + ((i + s1 * 0.9) / GRASS_PER_SEG) * SEGMENT_LEN,
      lateral: side * (ROAD_WIDTH / 2 - 0.28 + s2 * 4.2),
      rotY: s2 * Math.PI * 2,
      scale: 0.72 + s1 * 0.78,
    });
    grassInstMesh.setColorAt(idx, tempInstColor.setHSL(0.20 + s2 * 0.07, 0.32, 0.68 + s1 * 0.28));
  }

  // 7) Natural Moss-Capped Boulders
  const boulders = [];
  for (let i = 0; i < BOULDERS_PER_SEG; i++) {
    const idx = segIndex * BOULDERS_PER_SEG + i;
    const s1 = segHash(segIndex, i, 20.1);
    const s2 = segHash(segIndex, i, 21.5);
    const side = i % 2 === 0 ? -1 : 1;
    boulders.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + s1 * SEGMENT_LEN,
      lateral: side * (ROAD_WIDTH / 2 + 1.35 + s2 * 4.2),
      rotX: (s1 - 0.5) * 0.45,
      rotY: s2 * Math.PI * 2,
      sx: 0.85 + s1 * 0.68,
      sy: 0.48 + s2 * 0.38,
      sz: 0.82 + s1 * 0.56,
    });
    boulderInstMesh.setColorAt(idx, tempInstColor.setHSL(0.22, 0.06, 0.78 + s2 * 0.2));
  }

  // 8) Small Gravel / Pebble Clusters along road edges
  const stones = [];
  for (let i = 0; i < STONES_PER_SEG; i++) {
    const idx = segIndex * STONES_PER_SEG + i;
    const s1 = segHash(segIndex, i, 23.4);
    const s2 = segHash(segIndex, i, 24.9);
    const side = i % 2 === 0 ? -1 : 1;
    stones.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + s1 * SEGMENT_LEN,
      lateral: side * (ROAD_WIDTH / 2 - 0.15 + s2 * 1.9),
      rotY: s1 * Math.PI * 2,
      scale: 0.65 + s2 * 0.85,
    });
    stoneInstMesh.setColorAt(idx, tempInstColor.setHSL(0.1, 0.08, 0.76 + s1 * 0.22));
  }

  // 9) Mossy Fallen Timber Logs & Forest Branches
  const logs = [];
  for (let i = 0; i < LOGS_PER_SEG; i++) {
    const idx = segIndex * LOGS_PER_SEG + i;
    const s1 = segHash(segIndex, i, 26.7);
    const s2 = segHash(segIndex, i, 28.1);
    const side = i % 2 === 0 ? -1 : 1;
    logs.push({
      idx,
      localZ: -SEGMENT_LEN / 2 + s1 * SEGMENT_LEN,
      lateral: side * (ROAD_WIDTH / 2 + 1.9 + s2 * 5.2),
      rotY: 0.45 + s1 * 2.2,
      scale: 0.78 + s2 * 0.5,
    });
    fallenLogInstMesh.setColorAt(idx, tempInstColor.setHSL(0.11, 0.14, 0.72 + s1 * 0.22));
  }

  // 10) Mountain Village Wooden Split-Rail Fences, Alpine Cabins, Street Lamps & Curve Signs
  const fences = [];
  for (let i = 0; i < FENCES_PER_SEG; i++) {
    const side = i < FENCES_PER_SEG / 2 ? -1 : 1;
    const slot = i % (FENCES_PER_SEG / 2);
    fences.push({
      idx: segIndex * FENCES_PER_SEG + i,
      localZ: -SEGMENT_LEN / 2 + (slot + 0.5) * (SEGMENT_LEN / (FENCES_PER_SEG / 2)),
      lateral: side * (ROAD_WIDTH / 2 + 0.38),
    });
  }

  const cabins = [];
  for (let i = 0; i < CABINS_PER_SEG; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const s1 = segHash(segIndex, i, 31.2);
    const s2 = segHash(segIndex, i, 33.7);
    cabins.push({
      idx: segIndex * CABINS_PER_SEG + i,
      localZ: -SEGMENT_LEN / 2 + ((i + 0.5) / CABINS_PER_SEG) * SEGMENT_LEN,
      lateral: side * (10.2 + s1 * 3.6),
      side,
      scale: 0.92 + s2 * 0.25,
    });
  }

  const lamps = [];
  for (let i = 0; i < LAMPS_PER_SEG; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    lamps.push({
      idx: segIndex * LAMPS_PER_SEG + i,
      localZ: -SEGMENT_LEN / 2 + ((i + 0.5) / LAMPS_PER_SEG) * SEGMENT_LEN,
      lateral: side * (ROAD_WIDTH / 2 + 0.55),
      side,
    });
  }

  const signs = [];
  for (let i = 0; i < SIGNS_PER_SEG; i++) {
    signs.push({
      idx: segIndex * SIGNS_PER_SEG + i,
      localZ: -SEGMENT_LEN / 2 + (i === 0 ? -9 : 9),
    });
  }

  scene.add(group);
  return {
    group,
    roadGeo,
    roadBasePos,
    floorGeo,
    floorBasePos,
    giants,
    spruces,
    distantTrees,
    bushes,
    ferns,
    grass,
    boulders,
    stones,
    logs,
    fences,
    cabins,
    lamps,
    signs,
    segZ: 0,
  };
}

function getZoneAtZ(wz) {
  const zc = Math.abs(wz) % 640;
  if (zc >= 95 && zc < 375) return 1; // Mountain Village
  if (zc >= 375) return 2;             // High Alpine Ridge
  return 0;                            // Dense Pine Forest
}

function updateSegmentAt(seg, segZ) {
  seg.segZ = segZ;
  seg.group.position.set(0, 0, segZ);

  const rPos = seg.roadGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const bx = seg.roadBasePos[i * 3];
    const bz = seg.roadBasePos[i * 3 + 2];
    const wz = segZ + bz;
    rPos.setXYZ(i, bx + getRoadX(wz), getRoadY(wz) + 0.04, bz);
  }
  rPos.needsUpdate = true;

  const fPos = seg.floorGeo.attributes.position;
  for (let i = 0; i < fPos.count; i++) {
    const bx = seg.floorBasePos[i * 3];
    const bz = seg.floorBasePos[i * 3 + 2];
    const wz = segZ + bz;
    fPos.setXYZ(i, bx + getRoadX(wz), getRoadY(wz) + getTerrainOffsetY(bx, wz), bz);
  }
  fPos.needsUpdate = true;

  for (const t of seg.giants) {
    const wz = segZ + t.localZ;
    const hideInVillage = getZoneAtZ(wz) === 1 && Math.abs(t.lateral) < 13.5;
    dummyObj.position.set(getRoadX(wz) + t.lateral, getRoadY(wz) + getTerrainOffsetY(t.lateral, wz) - 0.22, wz);
    dummyObj.rotation.set(t.rotX, t.rotY, t.rotZ);
    if (hideInVillage) dummyObj.scale.setScalar(0);
    else dummyObj.scale.set(t.scaleX, t.scaleY, t.scaleX);
    dummyObj.updateMatrix();
    trunkInstMesh.setMatrixAt(t.idx, dummyObj.matrix);
    pineInstMesh.setMatrixAt(t.idx, dummyObj.matrix);
  }
  flushInstSlice(trunkInstMesh, seg.giants[0].idx, seg.giants.length);
  flushInstSlice(pineInstMesh, seg.giants[0].idx, seg.giants.length);

  for (const t of seg.spruces) {
    const wz = segZ + t.localZ;
    const hideInVillage = getZoneAtZ(wz) === 1 && Math.abs(t.lateral) < 12.5;
    dummyObj.position.set(getRoadX(wz) + t.lateral, getRoadY(wz) + getTerrainOffsetY(t.lateral, wz) - 0.18, wz);
    dummyObj.rotation.set(t.rotX, t.rotY, t.rotZ);
    if (hideInVillage) dummyObj.scale.setScalar(0);
    else dummyObj.scale.set(t.scaleX, t.scaleY, t.scaleX);
    dummyObj.updateMatrix();
    spruceTrunkInstMesh.setMatrixAt(t.idx, dummyObj.matrix);
    firInstMesh.setMatrixAt(t.idx, dummyObj.matrix);
  }
  flushInstSlice(spruceTrunkInstMesh, seg.spruces[0].idx, seg.spruces.length);
  flushInstSlice(firInstMesh, seg.spruces[0].idx, seg.spruces.length);

  for (const d of seg.distantTrees) {
    const wz = segZ + d.localZ;
    dummyObj.position.set(getRoadX(wz) + d.lateral, getRoadY(wz) + getTerrainOffsetY(d.lateral, wz) - 0.35, wz);
    dummyObj.rotation.set(0, d.rotY, 0);
    dummyObj.scale.set(d.scaleX, d.scaleY, d.scaleX);
    dummyObj.updateMatrix();
    distantTreeInstMesh.setMatrixAt(d.idx, dummyObj.matrix);
  }
  flushInstSlice(distantTreeInstMesh, seg.distantTrees[0].idx, seg.distantTrees.length);

  for (const b of seg.bushes) {
    const wz = segZ + b.localZ;
    dummyObj.position.set(getRoadX(wz) + b.lateral, getRoadY(wz) + getTerrainOffsetY(b.lateral, wz) - 0.08, wz);
    dummyObj.rotation.set(0, b.rotY, 0);
    dummyObj.scale.setScalar(b.scale);
    dummyObj.updateMatrix();
    bushInstMesh.setMatrixAt(b.idx, dummyObj.matrix);
  }
  flushInstSlice(bushInstMesh, seg.bushes[0].idx, seg.bushes.length);

  for (const f of seg.ferns) {
    const wz = segZ + f.localZ;
    dummyObj.position.set(getRoadX(wz) + f.lateral, getRoadY(wz) + getTerrainOffsetY(f.lateral, wz) - 0.06, wz);
    dummyObj.rotation.set(0, f.rotY, 0);
    dummyObj.scale.setScalar(f.scale);
    dummyObj.updateMatrix();
    fernInstMesh.setMatrixAt(f.idx, dummyObj.matrix);
  }
  flushInstSlice(fernInstMesh, seg.ferns[0].idx, seg.ferns.length);

  for (const g of seg.grass) {
    const wz = segZ + g.localZ;
    const baseY = Math.abs(g.lateral) < 4.35 ? 0.01 : getTerrainOffsetY(g.lateral, wz);
    dummyObj.position.set(getRoadX(wz) + g.lateral, getRoadY(wz) + baseY - 0.03, wz);
    dummyObj.rotation.set(0, g.rotY, 0);
    dummyObj.scale.setScalar(g.scale);
    dummyObj.updateMatrix();
    grassInstMesh.setMatrixAt(g.idx, dummyObj.matrix);
  }
  flushInstSlice(grassInstMesh, seg.grass[0].idx, seg.grass.length);

  for (const b of seg.boulders) {
    const wz = segZ + b.localZ;
    dummyObj.position.set(getRoadX(wz) + b.lateral, getRoadY(wz) + getTerrainOffsetY(b.lateral, wz) + 0.14, wz);
    dummyObj.rotation.set(b.rotX, b.rotY, 0);
    dummyObj.scale.set(b.sx, b.sy, b.sz);
    dummyObj.updateMatrix();
    boulderInstMesh.setMatrixAt(b.idx, dummyObj.matrix);
  }
  flushInstSlice(boulderInstMesh, seg.boulders[0].idx, seg.boulders.length);

  for (const s of seg.stones) {
    const wz = segZ + s.localZ;
    const baseY = Math.abs(s.lateral) < 4.35 ? 0.04 : getTerrainOffsetY(s.lateral, wz) + 0.05;
    dummyObj.position.set(getRoadX(wz) + s.lateral, getRoadY(wz) + baseY, wz);
    dummyObj.rotation.set(0, s.rotY, 0);
    dummyObj.scale.setScalar(s.scale);
    dummyObj.updateMatrix();
    stoneInstMesh.setMatrixAt(s.idx, dummyObj.matrix);
  }
  flushInstSlice(stoneInstMesh, seg.stones[0].idx, seg.stones.length);

  for (const l of seg.logs) {
    const wz = segZ + l.localZ;
    dummyObj.position.set(getRoadX(wz) + l.lateral, getRoadY(wz) + getTerrainOffsetY(l.lateral, wz) + 0.12, wz);
    dummyObj.rotation.set(0.03, l.rotY, 0.06);
    dummyObj.scale.setScalar(getZoneAtZ(wz) === 1 ? 0 : l.scale);
    dummyObj.updateMatrix();
    fallenLogInstMesh.setMatrixAt(l.idx, dummyObj.matrix);
  }
  flushInstSlice(fallenLogInstMesh, seg.logs[0].idx, seg.logs.length);

  for (const fn of seg.fences) {
    const wz = segZ + fn.localZ;
    const z = getZoneAtZ(wz);
    const yaw = getRoadAngleY(wz);
    const showFence = z === 1 || Math.abs(yaw) > 0.12;
    dummyObj.position.set(getRoadX(wz) + fn.lateral, getRoadY(wz) - 0.02, wz);
    dummyObj.rotation.set(getRoadSlopeX(wz), yaw, 0);
    dummyObj.scale.setScalar(showFence ? 1 : 0);
    dummyObj.updateMatrix();
    fenceInstMesh.setMatrixAt(fn.idx, dummyObj.matrix);
  }
  flushInstSlice(fenceInstMesh, seg.fences[0].idx, seg.fences.length);

  for (const c of seg.cabins) {
    const wz = segZ + c.localZ;
    const inVillage = getZoneAtZ(wz) === 1;
    dummyObj.position.set(getRoadX(wz) + c.lateral, getRoadY(wz) + getTerrainOffsetY(c.lateral, wz) - 0.2, wz);
    dummyObj.rotation.set(0, getRoadAngleY(wz) + (c.side < 0 ? Math.PI * 0.5 : -Math.PI * 0.5), 0);
    dummyObj.scale.setScalar(inVillage ? c.scale : 0);
    dummyObj.updateMatrix();
    cabinBodyInstMesh.setMatrixAt(c.idx, dummyObj.matrix);
    cabinRoofInstMesh.setMatrixAt(c.idx, dummyObj.matrix);
    cabinWinInstMesh.setMatrixAt(c.idx, dummyObj.matrix);
  }
  flushInstSlice(cabinBodyInstMesh, seg.cabins[0].idx, seg.cabins.length);
  flushInstSlice(cabinRoofInstMesh, seg.cabins[0].idx, seg.cabins.length);
  flushInstSlice(cabinWinInstMesh, seg.cabins[0].idx, seg.cabins.length);

  for (const lm of seg.lamps) {
    const wz = segZ + lm.localZ;
    const inVillage = getZoneAtZ(wz) === 1;
    dummyObj.position.set(getRoadX(wz) + lm.lateral, getRoadY(wz) - 0.06, wz);
    dummyObj.rotation.set(0, lm.side < 0 ? 0 : Math.PI, 0);
    dummyObj.scale.setScalar(inVillage ? 1 : 0);
    dummyObj.updateMatrix();
    lampPostInstMesh.setMatrixAt(lm.idx, dummyObj.matrix);
    lampBulbInstMesh.setMatrixAt(lm.idx, dummyObj.matrix);
  }
  flushInstSlice(lampPostInstMesh, seg.lamps[0].idx, seg.lamps.length);
  flushInstSlice(lampBulbInstMesh, seg.lamps[0].idx, seg.lamps.length);

  for (const sg of seg.signs) {
    const wz = segZ + sg.localZ;
    const yaw = getRoadAngleY(wz);
    const showSign = Math.abs(yaw) > 0.14;
    const outerSide = yaw > 0 ? -1 : 1;
    const lat = outerSide * (ROAD_WIDTH / 2 + 0.55);
    dummyObj.position.set(getRoadX(wz) + lat, getRoadY(wz) - 0.04, wz);
    dummyObj.rotation.set(0, yaw + (outerSide < 0 ? 0.25 : -0.25), 0);
    dummyObj.scale.setScalar(showSign ? 1 : 0);
    dummyObj.updateMatrix();
    signInstMesh.setMatrixAt(sg.idx, dummyObj.matrix);
  }
  flushInstSlice(signInstMesh, seg.signs[0].idx, seg.signs.length);
}

const segments = [];
for (let i = 0; i < NUM_SEGMENTS; i++) {
  const seg = createForestSegment(i);
  updateSegmentAt(seg, -i * SEGMENT_LEN + SEGMENT_LEN / 2);
  segments.push(seg);
}
for (const inst of [
  trunkInstMesh,
  pineInstMesh,
  spruceTrunkInstMesh,
  firInstMesh,
  distantTreeInstMesh,
  bushInstMesh,
  fernInstMesh,
  grassInstMesh,
  boulderInstMesh,
  stoneInstMesh,
  fallenLogInstMesh,
]) {
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
}

// Player Car
const playerMesh = createCarMesh(0xe4e8ee);
scene.add(playerMesh.group);

// Pooled 3D Gravel Dust / Skid Particles (1 single Points draw call)
const DUST_COUNT = 36;
const dustPositions = new Float32Array(DUST_COUNT * 3);
const dustPool = Array.from({ length: DUST_COUNT }, () => ({
  active: false,
  x: 0,
  y: -50,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  life: 0,
}));
for (let i = 0; i < DUST_COUNT; i++) dustPositions[i * 3 + 1] = -50;
const dustGeo = new THREE.BufferGeometry();
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
const dustMat = new THREE.PointsMaterial({
  map: glowDotTex,
  color: 0xa8967c,
  size: 1.05,
  transparent: true,
  opacity: 0.42,
  depthWrite: false,
});
const dustPoints = new THREE.Points(dustGeo, dustMat);
dustPoints.frustumCulled = false;
scene.add(dustPoints);
let dustCursor = 0;

function spawnDustPuff(x, y, z, vx, vz) {
  const p = dustPool[dustCursor];
  dustCursor = (dustCursor + 1) % DUST_COUNT;
  p.active = true;
  p.x = x + (Math.random() - 0.5) * 0.25;
  p.y = y + 0.14;
  p.z = z + (Math.random() - 0.5) * 0.25;
  p.vx = vx + (Math.random() - 0.5) * 1.4;
  p.vy = 0.7 + Math.random() * 0.9;
  p.vz = vz + (Math.random() - 0.5) * 1.4;
  p.life = 0.35 + Math.random() * 0.25;
}

// Attach lightweight volumetric headlight cones & glowing taillight halos to playerMesh.group (preserved across GLB swap)
const carLightsGroup = new THREE.Group();
const headConeGeo = new THREE.ConeGeometry(2.4, 18, 12, 1, true);
headConeGeo.translate(0, -9, 0);
headConeGeo.rotateX(Math.PI / 2); // apex at 0, widens forward along -Z
for (const sx of [-0.63, 0.63]) {
  const cone = new THREE.Mesh(headConeGeo, headBeamMat);
  cone.position.set(sx, 0.56, -1.92);
  carLightsGroup.add(cone);

  const tailHalo = new THREE.Sprite(tailGlowMat);
  tailHalo.position.set(sx, 0.73, 1.95);
  tailHalo.scale.set(0.72, 0.5, 1);
  carLightsGroup.add(tailHalo);
}
playerMesh.group.add(carLightsGroup);

// Traffic / Competitive AI Racers (5 rivals racing the 3-lap rally course)
const TRAFFIC_COLORS = [0xc81d25, 0x1d4ed8, 0xd97706, 0x64748b, 0x15803d];
const traffic = [];
for (let i = 0; i < 5; i++) {
  const car = createCarMesh(TRAFFIC_COLORS[i]);
  car.group.visible = false;
  scene.add(car.group);
  traffic.push({
    mesh: car,
    color: TRAFFIC_COLORS[i],
    active: false,
    laneOffset: LANE_X[i % LANE_X.length],
    targetLane: LANE_X[i % LANE_X.length],
    z: -20 - i * 16,
    speed: 38 + i * 3.5,
    baseCruise: 40 + i * 3.8,
    laneTimer: 1.5 + i * 0.7,
    passed: false,
  });
}

// Pooled Collision Sparks (1 Points draw call)
const SPARK_COUNT = 24;
const sparkPositions = new Float32Array(SPARK_COUNT * 3);
const sparkPool = Array.from({ length: SPARK_COUNT }, () => ({
  active: false, x: 0, y: -50, z: 0, vx: 0, vy: 0, vz: 0, life: 0,
}));
for (let i = 0; i < SPARK_COUNT; i++) sparkPositions[i * 3 + 1] = -50;
const sparkGeo = new THREE.BufferGeometry();
sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPositions, 3));
const sparkMat = new THREE.PointsMaterial({
  map: glowDotTex,
  color: 0xffb347,
  size: 0.7,
  transparent: true,
  opacity: 0.9,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
});
const sparkPoints = new THREE.Points(sparkGeo, sparkMat);
sparkPoints.frustumCulled = false;
scene.add(sparkPoints);
let sparkCursor = 0;

function spawnSparks(x, y, z) {
  for (let n = 0; n < 12; n++) {
    const p = sparkPool[sparkCursor];
    sparkCursor = (sparkCursor + 1) % SPARK_COUNT;
    p.active = true;
    p.x = x;
    p.y = y + 0.55;
    p.z = z;
    p.vx = (Math.random() - 0.5) * 14;
    p.vy = 2.5 + Math.random() * 5.5;
    p.vz = (Math.random() - 0.5) * 14;
    p.life = 0.28 + Math.random() * 0.22;
  }
}

// Pooled 3D Weather Rain Streaks (1 LineSegments draw call)
const RAIN_COUNT = 130;
const rainPositions = new Float32Array(RAIN_COUNT * 6);
const rainDrops = Array.from({ length: RAIN_COUNT }, () => ({
  x: (Math.random() - 0.5) * 34,
  y: Math.random() * 18,
  z: -Math.random() * 44,
}));
const rainGeo = new THREE.BufferGeometry();
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
const rainMat = new THREE.LineBasicMaterial({
  color: 0xdbeafe,
  transparent: true,
  opacity: 0.58,
  depthWrite: false,
});
const rainLines = new THREE.LineSegments(rainGeo, rainMat);
rainLines.visible = false;
rainLines.frustumCulled = false;
scene.add(rainLines);

// Wooden Rally Lap Gate Arch (moves to next 1000m lap checkpoint)
const lapArch = new THREE.Group();
const archPostGeo = new THREE.CylinderGeometry(0.18, 0.22, 6.2, 8);
const archBannerTex = (() => {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 16; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#111614' : '#f1f5f9';
      ctx.fillRect(x * 16, y * 16, 16, 16);
    }
  }
  ctx.fillStyle = 'rgba(14, 20, 16, 0.85)';
  ctx.fillRect(48, 12, 160, 40);
  ctx.fillStyle = '#fbbf24';
  ctx.font = 'bold 20px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('CEDAR RUN LAP', 128, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
})();
const archPostL = new THREE.Mesh(archPostGeo, trunkMat);
archPostL.position.set(-ROAD_WIDTH / 2 - 0.4, 3.0, 0);
const archPostR = new THREE.Mesh(archPostGeo, trunkMat);
archPostR.position.set(ROAD_WIDTH / 2 + 0.4, 3.0, 0);
const archBeam = new THREE.Mesh(
  new THREE.BoxGeometry(ROAD_WIDTH + 1.4, 1.1, 0.25),
  new THREE.MeshStandardMaterial({ map: archBannerTex, roughness: 0.7 })
);
archBeam.position.set(0, 5.5, 0);
lapArch.add(archPostL, archPostR, archBeam);
scene.add(lapArch);
const LAP_DISTANCE = 1000;
const TOTAL_LAPS = 3;

// Load local Ferrari GLB + DRACOLoader
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/libs/draco/gltf/');
const gltfLoader = new GLTFLoader().setDRACOLoader(dracoLoader);

// Procedural Automotive Detail Textures (Carbon-Fiber Weave, Perforated Leather, Tire Tread)
function makeProceduralMap(size, drawFn, rx = 1, ry = 1, isColor = true) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  drawFn(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  if (isColor) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const carbonDiffTex = makeProceduralMap(64, (ctx, s) => {
  ctx.fillStyle = '#191b1f';
  ctx.fillRect(0, 0, s, s);
  for (let y = 0; y < s; y += 8) {
    for (let x = 0; x < s; x += 8) {
      ctx.fillStyle = (x + y) % 16 === 0 ? '#2b2f36' : '#111316';
      ctx.fillRect(x, y, 6, 4);
      ctx.fillRect(x + 2, y + 4, 6, 4);
    }
  }
}, 8, 8, true);

const carbonBumpTex = makeProceduralMap(64, (ctx, s) => {
  ctx.fillStyle = '#707070';
  ctx.fillRect(0, 0, s, s);
  for (let y = 0; y < s; y += 8) {
    for (let x = 0; x < s; x += 8) {
      ctx.fillStyle = (x + y) % 16 === 0 ? '#d8d8d8' : '#404040';
      ctx.fillRect(x, y, 6, 4);
    }
  }
}, 8, 8, false);

const leatherBumpTex = makeProceduralMap(64, (ctx, s) => {
  ctx.fillStyle = '#909090';
  ctx.fillRect(0, 0, s, s);
  for (let i = 0; i < 600; i++) {
    const v = 110 + Math.floor(Math.random() * 60);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(Math.random() * s, Math.random() * s, 2, 2);
  }
}, 6, 6, false);

const tireTreadBumpTex = makeProceduralMap(64, (ctx, s) => {
  ctx.fillStyle = '#909090';
  ctx.fillRect(0, 0, s, s);
  ctx.fillStyle = '#252525';
  for (let y = 0; y < s; y += 10) {
    ctx.fillRect(8, y, 16, 4);
    ctx.fillRect(40, y + 4, 16, 4);
  }
}, 1, 6, false);

// Shared Upgraded PBR Automotive Materials
const carbonFiberMat = new THREE.MeshPhysicalMaterial({
  map: carbonDiffTex,
  bumpMap: carbonBumpTex,
  bumpScale: 0.015,
  roughness: 0.28,
  metalness: 0.35,
  clearcoat: 0.75,
  clearcoatRoughness: 0.08,
});

const chromePolishedMat = new THREE.MeshStandardMaterial({
  color: 0xf1f5f9,
  metalness: 1.0,
  roughness: 0.05,
  envMapIntensity: 1.45,
});

const alloyRimMat = new THREE.MeshPhysicalMaterial({
  color: 0xe2e8f0,
  metalness: 0.92,
  roughness: 0.16,
  clearcoat: 0.45,
  clearcoatRoughness: 0.1,
  envMapIntensity: 1.3,
});

const bremboCaliperMat = new THREE.MeshPhysicalMaterial({
  color: 0xdc2626,
  metalness: 0.55,
  roughness: 0.24,
  clearcoat: 0.85,
  clearcoatRoughness: 0.08,
});

const rubberTireMat = new THREE.MeshStandardMaterial({
  color: 0x16171a,
  bumpMap: tireTreadBumpTex,
  bumpScale: 0.03,
  roughness: 0.86,
  metalness: 0.02,
});

const leatherDarkMat = new THREE.MeshStandardMaterial({
  color: 0x1f2228,
  bumpMap: leatherBumpTex,
  bumpScale: 0.012,
  roughness: 0.64,
  metalness: 0.04,
});

const cockpitTrimMat = new THREE.MeshStandardMaterial({
  color: 0x262b34,
  bumpMap: leatherBumpTex,
  bumpScale: 0.008,
  roughness: 0.44,
  metalness: 0.3,
});

const carpetMat = new THREE.MeshStandardMaterial({
  color: 0x14161a,
  roughness: 0.92,
  metalness: 0.02,
});

const leatherRedMat = new THREE.MeshStandardMaterial({
  color: 0x5c1d1d,
  bumpMap: leatherBumpTex,
  bumpScale: 0.012,
  roughness: 0.58,
  metalness: 0.04,
});

const playerHeadLensMat = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  emissive: 0xfff5e0,
  emissiveIntensity: 0.7,
  roughness: 0.08,
  metalness: 0.1,
  transparent: true,
  opacity: 0.76,
});

const playerTailLensMat = new THREE.MeshStandardMaterial({
  color: 0xb91c1c,
  emissive: 0xff1e2d,
  emissiveIntensity: 1.2,
  roughness: 0.1,
  metalness: 0.1,
  transparent: true,
  opacity: 0.9,
});

const playerBrakeStripMat = new THREE.MeshStandardMaterial({
  color: 0x7f1d1d,
  emissive: 0xff1122,
  emissiveIntensity: 0.2,
  roughness: 0.12,
});

const shiftLedMat = new THREE.MeshStandardMaterial({
  color: 0x450a0a,
  emissive: 0xff1e2d,
  emissiveIntensity: 0.1,
});

const reverseLampMat = new THREE.MeshStandardMaterial({
  color: 0x334155,
  emissive: 0xffffff,
  emissiveIntensity: 0.05,
  roughness: 0.14,
});

// Sculpted carbon-fiber rear aero wing geometry (ExtrudeGeometry airfoil, reused)
const aeroWingGeo = (() => {
  const foil = new THREE.Shape();
  foil.moveTo(-0.14, 0.0);
  foil.quadraticCurveTo(0.0, 0.038, 0.15, 0.012);
  foil.lineTo(0.14, -0.01);
  foil.quadraticCurveTo(0.0, 0.005, -0.14, -0.015);
  foil.closePath();
  const g = new THREE.ExtrudeGeometry(foil, {
    depth: 1.56,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.01,
    bevelSegments: 2,
  });
  g.center();
  g.rotateY(Math.PI / 2);
  return g;
})();
const wingStrutGeo = new THREE.CylinderGeometry(0.018, 0.025, 0.16, 6);
const revHousingGeo = new THREE.BoxGeometry(0.098, 0.032, 0.024);
const revLedGeo = new THREE.BoxGeometry(0.082, 0.02, 0.028);

function buildFerrariInstance(sourceScene, paintColor, castCarShadow, isPlayerHero = false) {
  const model = sourceScene.clone(true);
  const wheels = [];
  const wheelSteerHolders = [];
  const frontWheelPivots = [];

  const bodyMat = isPlayerHero
    ? new THREE.MeshPhysicalMaterial({
        color: paintColor,
        metalness: 0.80,
        roughness: 0.11,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        envMapIntensity: 1.35,
      })
    : new THREE.MeshStandardMaterial({
        color: paintColor,
        metalness: 0.78,
        roughness: 0.16,
        envMapIntensity: 1.25,
      });

  const carGlassMat = isPlayerHero
    ? new THREE.MeshPhysicalMaterial({
        color: 0x0f1a22,
        metalness: 0.12,
        roughness: 0.03,
        clearcoat: 1.0,
        ior: 1.52,
        transparent: true,
        opacity: 0.38,
        depthWrite: false,
        envMapIntensity: 1.55,
      })
    : new THREE.MeshStandardMaterial({
        color: 0x0f1a22,
        metalness: 0.25,
        roughness: 0.08,
        transparent: true,
        opacity: 0.72,
        envMapIntensity: 1.35,
      });

  model.traverse((node) => {
    if (!node.isMesh) return;
    const mName = (node.material?.name || '').toLowerCase();
    const nName = (node.name || '').toLowerCase();
    const isShadowHull = mName.includes('body_color') || nName === 'body';
    const isMajorBody = isShadowHull || nName.includes('wheel');
    node.castShadow = castCarShadow && isShadowHull;
    node.receiveShadow = isMajorBody;

    if (nName === 'brake') {
      node.material = bremboCaliperMat;
    } else if (nName === 'wheel' || nName.startsWith('rim_')) {
      node.material = alloyRimMat;
    } else if (nName === 'tire' || mName.includes('tires')) {
      node.material = rubberTireMat;
    } else if (nName === 'steering_red_lights') {
      node.material = shiftLedMat;
    } else if (nName === 'brakes') {
      node.material = isPlayerHero ? playerBrakeStripMat : playerTailLensMat;
    } else if (nName === 'lights_red' || mName.includes('taillight_glass')) {
      node.material = playerTailLensMat;
    } else if (mName.includes('body_color') || mName === 'body_color') {
      node.material = bodyMat;
    } else if (mName.includes('glass_gray')) {
      node.material = carGlassMat;
    } else if (mName.includes('projector_glass') || mName.includes('turn_signal_led')) {
      node.material = playerHeadLensMat;
    } else if (mName.includes('carbon_fiber')) {
      node.material = carbonFiberMat;
    } else if (mName.includes('metal_chrome')) {
      node.material = chromePolishedMat;
    } else if (mName.includes('leather_red')) {
      node.material = leatherRedMat;
    } else if (mName.includes('interior_light') || mName.includes('plastic_gray')) {
      node.material = cockpitTrimMat;
    } else if (mName.includes('carpet')) {
      node.material = carpetMat;
    } else if (mName.includes('leather') || mName.includes('interior_dark')) {
      node.material = leatherDarkMat;
    }
  });

  for (const wName of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) {
    const w = model.getObjectByName(wName);
    if (!w) continue;
    wheels.push(w);
    const holder = new THREE.Group();
    holder.position.copy(w.position);
    holder.userData.baseY = w.position.y;
    w.position.set(0, 0, 0);
    w.parent.add(holder);
    // Keep brake caliper/disc anchored to non-spinning knuckle while alloy rim & tire rotate!
    const brakePart = w.getObjectByName('brake');
    if (brakePart) holder.add(brakePart);
    holder.add(w);
    wheelSteerHolders.push(holder);
    if (wName === 'wheel_fl' || wName === 'wheel_fr') {
      frontWheelPivots.push(holder);
    }
  }

  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const s = 4.1 / Math.max(size.z, 0.1);
  model.scale.setScalar(s);
  const scaledBox = new THREE.Box3().setFromObject(model);
  model.position.y = -scaledBox.min.y;

  // Add subtle carbon rear aero lip spoiler & functional white reverse LEDs on player Ferrari
  if (isPlayerHero) {
    const spoilerGroup = new THREE.Group();
    const wingMesh = new THREE.Mesh(aeroWingGeo, carbonFiberMat);
    wingMesh.position.set(0, 0.96, 1.84);
    wingMesh.castShadow = true;
    const strutL = new THREE.Mesh(wingStrutGeo, chromePolishedMat);
    strutL.position.set(-0.42, 0.87, 1.84);
    const strutR = new THREE.Mesh(wingStrutGeo, chromePolishedMat);
    strutR.position.set(0.42, 0.87, 1.84);
    spoilerGroup.add(wingMesh, strutL, strutR);

    for (const rx of [-0.27, 0.27]) {
      const revHousing = new THREE.Mesh(revHousingGeo, carbonFiberMat);
      revHousing.position.set(rx, 0.41, 1.996);
      const revLed = new THREE.Mesh(revLedGeo, reverseLampMat);
      revLed.position.set(rx, 0.41, 2.002);
      spoilerGroup.add(revHousing, revLed);
    }
    // Attach directly in root normalized space via wrapper
    const heroGroup = new THREE.Group();
    heroGroup.add(model, spoilerGroup);

    const steeringWheel = model.getObjectByName('steering_wheel') || null;
    let cockpitEye = { x: -0.34, y: 0.93, z: 0.12 };
    if (steeringWheel) {
      model.updateMatrixWorld(true);
      const swBox = new THREE.Box3().setFromObject(steeringWheel);
      const swCenter = swBox.getCenter(new THREE.Vector3());
      cockpitEye = { x: swCenter.x, y: swCenter.y + 0.19, z: swCenter.z + 0.14 };
    }
    return { model: heroGroup, wheels, wheelSteerHolders, frontWheelPivots, steeringWheel, cockpitEye, glassMat: carGlassMat };
  }

  return { model, wheels, wheelSteerHolders, frontWheelPivots, steeringWheel: null, cockpitEye: { x: -0.34, y: 0.93, z: 0.12 }, glassMat: null };
}

/** Merges static chassis sub-meshes sharing the same material bucket to slash WebGL draw calls. */
function optimizeCarHierarchy(root, isPlayerHero) {
  root.updateMatrixWorld(true);
  const animatedRoots = new Set();
  for (const wName of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) {
    const w = root.getObjectByName(wName);
    if (w) animatedRoots.add(w);
  }
  if (isPlayerHero) {
    const sw = root.getObjectByName('steering_wheel');
    if (sw) animatedRoots.add(sw);
  }

  function isUnderAnimated(obj) {
    let cur = obj;
    while (cur) {
      if (animatedRoots.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  }

  const buckets = new Map();
  const toRemove = [];
  root.traverse((node) => {
    if (!node.isMesh || isUnderAnimated(node) || !node.geometry) return;
    const mName = (node.material?.name || '').toLowerCase();
    const nName = (node.name || '').toLowerCase();
    let bucketKey = `mat:${mName}`;
    if (nName === 'brakes') bucketKey = 'node:brakes';
    else if (nName === 'lights_red') bucketKey = 'node:lights_red';
    else if (nName === 'steering_red_lights') bucketKey = 'node:steering_red_lights';

    const g = node.geometry.clone();
    g.applyMatrix4(node.matrixWorld);
    const keepUv = mName.includes('carbon') || mName.includes('tires');
    for (const attr of Object.keys(g.attributes)) {
      if (attr !== 'position' && attr !== 'normal' && !(keepUv && attr === 'uv')) {
        g.deleteAttribute(attr);
      }
    }
    if (keepUv && !g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, { geoms: [], mat: node.material, name: nName || bucketKey });
    }
    buckets.get(bucketKey).geoms.push(g);
    toRemove.push(node);
  });

  for (const n of toRemove) n.parent?.remove(n);
  for (const [key, b] of buckets.entries()) {
    if (b.geoms.length === 0) continue;
    const merged = b.geoms.length === 1 ? b.geoms[0] : mergeGeometries(b.geoms, false);
    if (b.geoms.length > 1) for (const g of b.geoms) g.dispose();
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.name = key === 'node:brakes' ? 'brakes' : key === 'node:lights_red' ? 'lights_red' : b.name;
    root.add(mesh);
  }

  // Merge duplicate alloy rim meshes inside each animated wheel_* pivot (keeps 'brake' & 'tire' separate)
  const invWheelMat = new THREE.Matrix4();
  const relMat = new THREE.Matrix4();
  for (const wName of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) {
    const w = root.getObjectByName(wName);
    if (!w) continue;
    invWheelMat.copy(w.matrixWorld).invert();
    const rimGeoms = [];
    const rimNodes = [];
    let rimMat = null;
    w.traverse((node) => {
      if (!node.isMesh || !node.geometry) return;
      const nn = (node.name || '').toLowerCase();
      if (nn === 'wheel' || nn.startsWith('rim_')) {
        const g = node.geometry.clone();
        relMat.multiplyMatrices(invWheelMat, node.matrixWorld);
        g.applyMatrix4(relMat);
        for (const attr of Object.keys(g.attributes)) {
          if (attr !== 'position' && attr !== 'normal') g.deleteAttribute(attr);
        }
        rimGeoms.push(g);
        rimNodes.push(node);
        if (!rimMat) rimMat = node.material;
      }
    });
    if (rimGeoms.length > 1) {
      for (const n of rimNodes) n.parent?.remove(n);
      const mergedRim = mergeGeometries(rimGeoms, false);
      for (const g of rimGeoms) g.dispose();
      if (mergedRim) {
        const rimMesh = new THREE.Mesh(mergedRim, rimMat);
        rimMesh.name = 'wheel';
        w.add(rimMesh);
      }
    }
  }
}

const carTemplates = { ferrari: null, supra: null };
let selectedCarKey = 'supra';

function buildSupraInstance(sourceScene, castCarShadow) {
  const model = sourceScene.clone(true);
  const wheels = [];
  const wheelSteerHolders = [];
  const frontWheelPivots = [];
  const supraGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x0f1a22,
    metalness: 0.12,
    roughness: 0.04,
    clearcoat: 1.0,
    ior: 1.52,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    envMapIntensity: 1.5,
  });

  model.traverse((node) => {
    if (!node.isMesh) return;
    const nName = (node.name || '').toLowerCase();
    node.castShadow = castCarShadow && nName === 'carbody';
    node.receiveShadow = true;

    const mapMat = (mat) => {
      const mName = (mat?.name || '').toLowerCase();
      if (mName.includes('suprapaint')) {
        const cloned = mat.clone();
        cloned.clearcoat = 1.0;
        cloned.clearcoatRoughness = 0.04;
        cloned.envMapIntensity = 1.45;
        return cloned;
      }
      if (mName.includes('taillight')) return playerTailLensMat;
      if (mName.includes('headlight')) return playerHeadLensMat;
      if (mName.includes('tintedglass')) return supraGlassMat;
      if (mName.includes('redcaliper')) return bremboCaliperMat;
      if (mName.includes('rubbertire')) return rubberTireMat;
      if (mName.includes('blacktrim')) return carbonFiberMat;
      if (mName.includes('chromesilver')) return nName.startsWith('wheel_') ? alloyRimMat : chromePolishedMat;
      return mat;
    };

    node.material = Array.isArray(node.material) ? node.material.map(mapMat) : mapMat(node.material);
  });

  for (const wName of ['Wheel_FL', 'Wheel_FR', 'Wheel_RL', 'Wheel_RR']) {
    const w = model.getObjectByName(wName);
    if (!w) continue;
    wheels.push(w);
    const holder = new THREE.Group();
    holder.position.copy(w.position);
    holder.userData.baseY = w.position.y;
    w.position.set(0, 0, 0);
    w.parent.add(holder);
    holder.add(w);
    wheelSteerHolders.push(holder);
    if (wName === 'Wheel_FL' || wName === 'Wheel_FR') frontWheelPivots.push(holder);
  }

  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const s = 4.1 / Math.max(size.z, 0.1);
  model.scale.setScalar(s);
  const scaledBox = new THREE.Box3().setFromObject(model);
  model.position.y = -scaledBox.min.y;

  return {
    model,
    wheels,
    wheelSteerHolders,
    frontWheelPivots,
    steeringWheel: null,
    cockpitEye: { x: -0.32, y: 1.04, z: -0.14 },
    glassMat: supraGlassMat,
  };
}

function applyPlayerCar(key) {
  const tpl = carTemplates[key];
  if (!tpl) return;
  const pInst = key === 'supra' ? buildSupraInstance(tpl, true) : buildFerrariInstance(tpl, 0xe5e9ef, true, true);
  playerMesh.bodyGroup.clear();
  playerMesh.fallbackWheelsGroup.clear();
  playerMesh.bodyGroup.add(pInst.model);
  playerMesh.wheels.length = 0;
  playerMesh.wheels.push(...pInst.wheels);
  playerMesh.wheelSteerHolders.length = 0;
  playerMesh.wheelSteerHolders.push(...pInst.wheelSteerHolders);
  playerMesh.frontWheelPivots.length = 0;
  playerMesh.frontWheelPivots.push(...pInst.frontWheelPivots);
  playerMesh.steeringWheel = pInst.steeringWheel;
  playerMesh.cockpitEye = pInst.cockpitEye;
  playerMesh.glassMat = pInst.glassMat;
}

const pickSupra = document.getElementById('pickSupra');
const pickFerrari = document.getElementById('pickFerrari');
function selectCar(key) {
  selectedCarKey = key;
  pickSupra?.classList.toggle('active', key === 'supra');
  pickFerrari?.classList.toggle('active', key === 'ferrari');
  applyPlayerCar(key);
}
pickSupra?.addEventListener('click', () => selectCar('supra'));
pickFerrari?.addEventListener('click', () => selectCar('ferrari'));

gltfLoader.load('./assets/models/ferrari_hero_lod.glb', (gltf) => {
  const ferrariRoot = gltf.scene;
  optimizeCarHierarchy(ferrariRoot, true);
  carTemplates.ferrari = ferrariRoot;
  if (selectedCarKey === 'ferrari' || !carTemplates.supra) applyPlayerCar('ferrari');
});

gltfLoader.load('./assets/models/orange_supra.glb', (gltf) => {
  carTemplates.supra = gltf.scene;
  if (selectedCarKey === 'supra') applyPlayerCar('supra');
});

// Upgrade all 5 AI rival cars with optimized Draco LOD Ferrari GLB (no box placeholders!)
gltfLoader.load('./assets/models/ferrari_ai_lod.glb', (gltf) => {
  const aiRoot = gltf.scene;
  optimizeCarHierarchy(aiRoot, false);
  for (const t of traffic) {
    const tInst = buildFerrariInstance(aiRoot, t.color, false, false);
    t.mesh.bodyGroup.clear();
    t.mesh.fallbackWheelsGroup.clear();
    t.mesh.bodyGroup.add(tInst.model);
    t.mesh.wheels.length = 0;
    t.mesh.wheels.push(...tInst.wheels);
    t.mesh.wheelSteerHolders.length = 0;
    t.mesh.wheelSteerHolders.push(...tInst.wheelSteerHolders);
    t.mesh.frontWheelPivots.length = 0;
    t.mesh.frontWheelPivots.push(...tInst.frontWheelPivots);
  }
});

// Game State
const state = {
  running: false,
  laneOffset: 0,
  playerZ: 0,
  vx: 0,
  heading: 0,
  yawRate: 0,
  steerAngle: 0,
  slipAngle: 0,
  wheelAngle: 0,
  wheelspin: 0,
  speed: 0,
  accel: 0,
  // Real spring-damper suspension state
  suspY: 0,
  suspVel: 0,
  suspPitch: 0,
  pitchVel: 0,
  suspRoll: 0,
  rollVel: 0,
  camForwardBias: 0,
  baseMaxSpeed: 76,
  nitro: 100,
  boostBlend: 0,
  gear: 1,
  rpm: 0.15,
  shiftTimer: 0,
  invulnTimer: 0,
  lives: 3,
  score: 0,
  distance: 0,
  raceTime: 0,
  lapStartTime: 0,
  lap: 1,
  bestLap: Number(localStorage.getItem('cedar_best_lap') || 0),
  toastTimer: 0,
  rain: false,
  absActive: false,
  tcsActive: false,
  wheelHeightFL: 0,
  wheelHeightFR: 0,
  wheelHeightRL: 0,
  wheelHeightRR: 0,
  spawnTimer: 0,
  camMode: 0,
  lightMode: 0, // 0: Sunlit Forest, 1: Golden Hour, 2: Night Headlights
  lightningTimer: 3.5,
  lightningFlash: 0,
  bestScore: Number(localStorage.getItem('turbo_race_best') || 0),
};

const input = { left: false, right: false, up: false, down: false, boost: false };

window.addEventListener('keydown', (e) => {
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') input.left = true;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') input.right = true;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') input.up = true;
  if (e.code === 'ArrowDown' || e.code === 'KeyS') input.down = true;
  if (e.code === 'Space') {
    input.boost = true;
    e.preventDefault();
  }
  if (e.code === 'KeyC') cycleCamera();
  if (e.code === 'KeyL') cycleLighting();
  if (e.code === 'KeyM') toggleSound();
  if (e.code === 'KeyR') toggleRain();
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') input.left = false;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') input.right = false;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') input.up = false;
  if (e.code === 'ArrowDown' || e.code === 'KeyS') input.down = false;
  if (e.code === 'Space') input.boost = false;
});

function bindTouchBtn(id, key) {
  const el = document.getElementById(id);
  const setActive = (val) => {
    input[key] = val;
    el.classList.toggle('active', val);
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch {}
    setActive(true);
  });
  el.addEventListener('pointerup', () => setActive(false));
  el.addEventListener('pointercancel', () => setActive(false));
}
bindTouchBtn('btnBrake', 'down');
bindTouchBtn('btnGas', 'up');
bindTouchBtn('btnBoost', 'boost');

// Continuous multi-touch sliding steering zone on left pad
const steerZone = document.querySelector('.touch-left');
const btnLeftEl = document.getElementById('btnLeft');
const btnRightEl = document.getElementById('btnRight');
let steerPointerId = null;

function updateSteerFromX(clientX) {
  const rectL = btnLeftEl.getBoundingClientRect();
  const rectR = btnRightEl.getBoundingClientRect();
  const midX = (rectL.right + rectR.left) * 0.5;
  const goLeft = clientX < midX;
  input.left = goLeft;
  input.right = !goLeft;
  btnLeftEl.classList.toggle('active', goLeft);
  btnRightEl.classList.toggle('active', !goLeft);
}

steerZone.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  steerPointerId = e.pointerId;
  try { steerZone.setPointerCapture(e.pointerId); } catch {}
  updateSteerFromX(e.clientX);
});
steerZone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== steerPointerId) return;
  updateSteerFromX(e.clientX);
});
function endSteerTouch(e) {
  if (e.pointerId !== steerPointerId) return;
  steerPointerId = null;
  input.left = false;
  input.right = false;
  btnLeftEl.classList.remove('active');
  btnRightEl.classList.remove('active');
}
steerZone.addEventListener('pointerup', endSteerTouch);
steerZone.addEventListener('pointercancel', endSteerTouch);

// UI Elements & Pooled Radar Dots (zero innerHTML GC churn)
const hud = document.getElementById('hud');
const startOverlay = document.getElementById('startOverlay');
const gameOverOverlay = document.getElementById('gameOverOverlay');
const lapVal = document.getElementById('lapVal');
const timeVal = document.getElementById('timeVal');
const distVal = document.getElementById('distVal');
const livesVal = document.getElementById('livesVal');
const speedVal = document.getElementById('speedVal');
const gearBadge = document.getElementById('gearBadge');
const nitroBar = document.getElementById('nitroBar');
const nitroPct = document.getElementById('nitroPct');
const posVal = document.getElementById('posVal');
const rivalGap = document.getElementById('rivalGap');
const radarDots = document.getElementById('radarDots');
const radarPlayer = document.getElementById('radarPlayer');
const trackerPanel = document.getElementById('trackerPanel');
const nitroVignette = document.getElementById('nitroVignette');
const lapToast = document.getElementById('lapToast');
const btnCam = document.getElementById('btnCam');
const btnFullscreen = document.getElementById('btnFullscreen');
const iconFsEnter = document.getElementById('iconFsEnter');
const iconFsExit = document.getElementById('iconFsExit');
const btnRadar = document.getElementById('btnRadar');
const btnLight = document.getElementById('btnLight');
const btnRain = document.getElementById('btnRain');
const btnSound = document.getElementById('btnSound');
const iconSoundOn = document.getElementById('iconSoundOn');
const iconSoundOff = document.getElementById('iconSoundOff');
const rpmBar = document.getElementById('rpmBar');
const slipTag = document.getElementById('slipTag');
const steerNeedle = document.getElementById('steerNeedle');
const absBadge = document.getElementById('absBadge');
const tcsBadge = document.getElementById('tcsBadge');

// Procedural Web Audio API Engine, Nitro, Gravel Skid, Upshift Pop, Crash & Thunder Synth
const audio = {
  ctx: null,
  muted: false,
  master: null,
  engOsc1: null,
  engOsc2: null,
  engOscSub: null,
  engFilter: null,
  engGain: null,
  nitroGain: null,
  nitroFilter: null,
  skidGain: null,
  skidFilter: null,
  noiseBuffer: null,
};

function initAudio() {
  if (audio.ctx) {
    if (audio.ctx.state === 'suspended' && !audio.muted) audio.ctx.resume();
    return;
  }
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  const ctx = new AudioCtx();
  audio.ctx = ctx;

  const master = ctx.createGain();
  master.gain.value = audio.muted ? 0 : 0.45;
  master.connect(ctx.destination);
  audio.master = master;

  // Engine dual-oscillator synth (V8/V10 rumble + harmonic) -> lowpass filter
  const engFilter = ctx.createBiquadFilter();
  engFilter.type = 'lowpass';
  engFilter.frequency.value = 260;
  engFilter.Q.value = 3.2;

  const engGain = ctx.createGain();
  engGain.gain.value = 0.0;
  engFilter.connect(engGain);
  engGain.connect(master);

  const osc1 = ctx.createOscillator();
  osc1.type = 'sawtooth';
  osc1.frequency.value = 58;
  osc1.connect(engFilter);
  osc1.start();

  const osc2 = ctx.createOscillator();
  osc2.type = 'triangle';
  osc2.frequency.value = 116;
  osc2.connect(engFilter);
  osc2.start();

  const oscSub = ctx.createOscillator();
  oscSub.type = 'sawtooth';
  oscSub.frequency.value = 29;
  oscSub.connect(engFilter);
  oscSub.start();

  audio.engOsc1 = osc1;
  audio.engOsc2 = osc2;
  audio.engOscSub = oscSub;
  audio.engFilter = engFilter;
  audio.engGain = engGain;

  // Shared 2-second white noise buffer for Nitro, gravel tire skid & crashes
  const bufSize = ctx.sampleRate * 2;
  const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;
  audio.noiseBuffer = noiseBuf;

  // Nitro whoosh loop
  const nitroSrc = ctx.createBufferSource();
  nitroSrc.buffer = noiseBuf;
  nitroSrc.loop = true;
  const nitroFilter = ctx.createBiquadFilter();
  nitroFilter.type = 'bandpass';
  nitroFilter.frequency.value = 950;
  nitroFilter.Q.value = 1.6;
  const nitroGain = ctx.createGain();
  nitroGain.gain.value = 0;
  nitroSrc.connect(nitroFilter);
  nitroFilter.connect(nitroGain);
  nitroGain.connect(master);
  nitroSrc.start();
  audio.nitroFilter = nitroFilter;
  audio.nitroGain = nitroGain;

  // Gravel / tire skid loop
  const skidSrc = ctx.createBufferSource();
  skidSrc.buffer = noiseBuf;
  skidSrc.loop = true;
  const skidFilter = ctx.createBiquadFilter();
  skidFilter.type = 'bandpass';
  skidFilter.frequency.value = 1200;
  skidFilter.Q.value = 2.2;
  const skidGain = ctx.createGain();
  skidGain.gain.value = 0;
  skidSrc.connect(skidFilter);
  skidFilter.connect(skidGain);
  skidGain.connect(master);
  skidSrc.start();
  audio.skidFilter = skidFilter;
  audio.skidGain = skidGain;
}

function playShiftPop() {
  if (!audio.ctx || audio.muted) return;
  const ctx = audio.ctx;
  const now = ctx.currentTime;
  const src = ctx.createBufferSource();
  src.buffer = audio.noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(320, now);
  filter.frequency.exponentialRampToValueAtTime(110, now + 0.09);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.32, now);
  g.gain.exponentialRampToValueAtTime(0.005, now + 0.095);
  src.connect(filter);
  filter.connect(g);
  g.connect(audio.master);
  src.start(now);
  src.stop(now + 0.1);
}

function playDownshiftBlip() {
  if (!audio.ctx || audio.muted) return;
  const ctx = audio.ctx;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(115, now);
  osc.frequency.exponentialRampToValueAtTime(165, now + 0.06);
  osc.frequency.exponentialRampToValueAtTime(85, now + 0.14);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.14, now);
  g.gain.exponentialRampToValueAtTime(0.004, now + 0.15);
  osc.connect(audio.engFilter);
  audio.engFilter.connect(g);
  g.connect(audio.master);
  osc.start(now);
  osc.stop(now + 0.16);
}

function playCrashSound() {
  if (!audio.ctx || audio.muted) return;
  const ctx = audio.ctx;
  const now = ctx.currentTime;

  const src = ctx.createBufferSource();
  src.buffer = audio.noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(700, now);
  filter.frequency.exponentialRampToValueAtTime(90, now + 0.45);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.85, now);
  g.gain.exponentialRampToValueAtTime(0.01, now + 0.5);
  src.connect(filter);
  filter.connect(g);
  g.connect(audio.master);
  src.start(now);
  src.stop(now + 0.52);
}

function playThunderSound() {
  if (!audio.ctx || audio.muted || !state.running) return;
  const ctx = audio.ctx;
  const now = ctx.currentTime + 0.25;
  const src = ctx.createBufferSource();
  src.buffer = audio.noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(160, now);
  filter.frequency.exponentialRampToValueAtTime(48, now + 1.4);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.01, now);
  g.gain.linearRampToValueAtTime(0.45, now + 0.12);
  g.gain.exponentialRampToValueAtTime(0.005, now + 1.5);
  src.connect(filter);
  filter.connect(g);
  g.connect(audio.master);
  src.start(now);
  src.stop(now + 1.55);
}

function toggleRain() {
  state.rain = !state.rain;
  btnRain.classList.toggle('active', state.rain);
  rainLines.visible = state.rain;
  roadWetUniform.value = state.rain ? 1.0 : 0.0;
  roadMat.roughness = state.rain ? 0.36 : 0.95;
  roadMat.envMapIntensity = state.rain ? 0.85 : 0.3;
}
btnRain.addEventListener('click', toggleRain);

function toggleSound() {
  audio.muted = !audio.muted;
  iconSoundOn.classList.toggle('hidden', audio.muted);
  iconSoundOff.classList.toggle('hidden', !audio.muted);
  if (audio.master && audio.ctx) {
    audio.master.gain.setTargetAtTime(audio.muted ? 0 : 0.45, audio.ctx.currentTime, 0.04);
  }
}
btnSound.addEventListener('click', toggleSound);

document.addEventListener('visibilitychange', () => {
  if (!audio.ctx) return;
  if (document.hidden) audio.ctx.suspend();
  else if (!audio.muted) audio.ctx.resume();
});

const LIGHTING_PRESETS = [
  {
    bg: 0xcfd9d4,
    zenith: 0x7699b2,
    fog: 0xc4d1cb,
    fogDensity: 0.0058,
    hemiSky: 0xd4e8e2,
    hemiGround: 0x1b2817,
    hemiInt: 0.56,
    sunColor: 0xffe4b5,
    sunInt: 3.15,
    sunOffset: [20, 22, 8],
    sunGlowAmt: 0.42,
    sunDapple: 0.95,
    envInt: 0.84,
    exposure: 0.98,
    beamOpacity: 0.28,
    beamColor: 0xffe6b3,
    headSpotInt: 0,
    headConeOpacity: 0.04,
    headLensEmissive: 0.5,
    cloudColor: 0xdce6e1,
    cloudOpacity: 0.52,
  },
  {
    bg: 0xd9b392,
    zenith: 0x5c6d8e,
    fog: 0xcc9f7c,
    fogDensity: 0.0066,
    hemiSky: 0xf8c99c,
    hemiGround: 0x221712,
    hemiInt: 0.54,
    sunColor: 0xff9b42,
    sunInt: 3.45,
    sunOffset: [25, 13, 8],
    sunGlowAmt: 0.64,
    sunDapple: 1.0,
    envInt: 0.76,
    exposure: 0.98,
    beamOpacity: 0.38,
    beamColor: 0xffb86c,
    headSpotInt: 45,
    headConeOpacity: 0.14,
    headLensEmissive: 1.4,
    cloudColor: 0xf0be95,
    cloudOpacity: 0.56,
  },
  {
    bg: 0x0e1620,
    zenith: 0x060a12,
    fog: 0x101924,
    fogDensity: 0.0105,
    hemiSky: 0x355070,
    hemiGround: 0x0a100c,
    hemiInt: 0.42,
    sunColor: 0x8ab8eb,
    sunInt: 0.65,
    sunOffset: [-14, 24, 12],
    sunGlowAmt: 0.16,
    sunDapple: 0.0,
    envInt: 0.28,
    exposure: 1.02,
    beamOpacity: 0.0,
    beamColor: 0x8ab8eb,
    headSpotInt: 165,
    headConeOpacity: 0.28,
    headLensEmissive: 2.6,
    cloudColor: 0x243140,
    cloudOpacity: 0.78,
  },
];

let sunOffsetVec = [20, 22, 8];
let activePreset = LIGHTING_PRESETS[0];
function applyLightingPreset(idx) {
  const p = LIGHTING_PRESETS[idx];
  activePreset = p;
  scene.background.setHex(p.bg);
  skyUniforms.uHorizon.value.setHex(p.fog);
  skyUniforms.uZenith.value.setHex(p.zenith);
  skyUniforms.uSunDir.value.set(p.sunOffset[0], p.sunOffset[1], -Math.abs(p.sunOffset[2])).normalize();
  skyUniforms.uSunGlowColor.value.setHex(p.sunColor);
  skyUniforms.uSunGlowAmt.value = p.sunGlowAmt;
  sunDappleUniform.value = p.sunDapple;
  scene.fog.color.setHex(p.fog);
  scene.fog.density = p.fogDensity;
  hemiLight.color.setHex(p.hemiSky);
  hemiLight.groundColor.setHex(p.hemiGround);
  hemiLight.intensity = p.hemiInt;
  sun.color.setHex(p.sunColor);
  sun.intensity = p.sunInt;
  sunOffsetVec = p.sunOffset;
  scene.environmentIntensity = p.envInt;
  renderer.toneMappingExposure = p.exposure;
  sunbeamMat.opacity = p.beamOpacity;
  sunbeamMat.color.setHex(p.beamColor);
  sunbeamsGroup.visible = p.beamOpacity > 0.01;
  pollenPoints.visible = p.beamOpacity > 0.01;
  pollenMat.color.setHex(p.beamColor);
  headLight.intensity = p.headSpotInt;
  headBeamMat.opacity = p.headConeOpacity;
  playerHeadLensMat.emissiveIntensity = p.headLensEmissive;
  cloudMat.color.setHex(p.cloudColor);
  cloudMat.opacity = p.cloudOpacity;
  cabinWindowMat.emissiveIntensity = idx === 0 ? 0.45 : idx === 1 ? 2.1 : 3.2;
  lampBulbMat.emissiveIntensity = idx === 0 ? 0.6 : idx === 1 ? 2.4 : 3.5;
}

function cycleLighting() {
  state.lightMode = (state.lightMode + 1) % LIGHTING_PRESETS.length;
  applyLightingPreset(state.lightMode);
}
btnLight.addEventListener('click', cycleLighting);
applyLightingPreset(0);

const radarDotEls = traffic.map(() => {
  const el = document.createElement('div');
  el.className = 'radar-dot';
  el.style.display = 'none';
  radarDots.appendChild(el);
  return el;
});

const hudCache = {
  lap: '',
  time: '',
  dist: '',
  lives: '',
  kmh: -1,
  gear: -1,
  nitro: -1,
  pos: '',
  gap: '',
  rpm: 0,
  slipState: '',
  abs: false,
  tcs: false,
  boost: false,
};

function formatRaceTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

function updateLapArch(lapIndex) {
  const z = -lapIndex * LAP_DISTANCE;
  lapArch.position.set(getRoadX(z), getRoadY(z), z);
  lapArch.rotation.y = getRoadAngleY(z);
}

function cycleCamera() {
  state.camMode = (state.camMode + 1) % 3;
}
btnCam.addEventListener('click', cycleCamera);
btnRadar.addEventListener('click', () => {
  trackerPanel.classList.toggle('hidden');
});

function syncFullscreenUi() {
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  iconFsEnter.classList.toggle('hidden', isFs);
  iconFsExit.classList.toggle('hidden', !isFs);
  btnFullscreen.classList.toggle('active', isFs);
  syncSize();
}

function toggleFullscreen() {
  const docEl = document.documentElement;
  const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  try {
    if (!isFs) {
      const req = docEl.requestFullscreen?.({ navigationUI: 'hide' }) || docEl.webkitRequestFullscreen?.();
      if (req && typeof req.catch === 'function') req.catch(() => {});
    } else {
      const exit = document.exitFullscreen?.() || document.webkitExitFullscreen?.();
      if (exit && typeof exit.catch === 'function') exit.catch(() => {});
    }
  } catch {}
}

btnFullscreen.addEventListener('click', toggleFullscreen);
document.addEventListener('fullscreenchange', syncFullscreenUi);
document.addEventListener('webkitfullscreenchange', syncFullscreenUi);

function startGame() {
  initAudio();
  state.running = true;
  state.laneOffset = 0;
  state.playerZ = 0;
  state.vx = 0;
  state.heading = 0;
  state.yawRate = 0;
  state.steerAngle = 0;
  state.slipAngle = 0;
  state.wheelAngle = 0;
  state.wheelspin = 0;
  state.accel = 0;
  state.suspY = 0;
  state.suspVel = 0;
  state.suspPitch = 0;
  state.pitchVel = 0;
  state.suspRoll = 0;
  state.rollVel = 0;
  state.camForwardBias = 0;
  state.speed = 0;
  for (let i = 0; i < DUST_COUNT; i++) {
    dustPool[i].active = false;
    dustPositions[i * 3 + 1] = -50;
  }
  dustGeo.attributes.position.needsUpdate = true;
  state.nitro = 100;
  state.boostBlend = 0;
  state.gear = 1;
  state.rpm = 0.15;
  state.shiftTimer = 0;
  state.invulnTimer = 0;
  state.lives = 3;
  state.score = 0;
  state.distance = 0;
  state.raceTime = 0;
  state.lapStartTime = 0;
  state.lap = 1;
  state.toastTimer = 0;
  lapToast.classList.add('hidden');
  state.spawnTimer = 0.7;

  for (let i = 0; i < SPARK_COUNT; i++) {
    sparkPool[i].active = false;
    sparkPositions[i * 3 + 1] = -50;
  }
  sparkGeo.attributes.position.needsUpdate = true;

  for (let i = 0; i < NUM_SEGMENTS; i++) {
    updateSegmentAt(segments[i], -i * SEGMENT_LEN + SEGMENT_LEN / 2);
  }
  updateLapArch(1);

  // Place 5 AI opponents on the starting grid ahead
  for (let i = 0; i < traffic.length; i++) {
    const t = traffic[i];
    t.active = true;
    t.laneOffset = LANE_X[i % LANE_X.length];
    t.targetLane = t.laneOffset;
    t.z = -18 - i * 16;
    t.speed = 18 + i * 2;
    t.baseCruise = 40 + i * 4.2;
    t.laneTimer = 1.4 + i * 0.6;
    t.passed = false;
    t.mesh.group.visible = true;
    radarDotEls[i].style.display = 'block';
  }

  startOverlay.classList.add('hidden');
  gameOverOverlay.classList.add('hidden');
  hud.classList.remove('hidden');
}

function endGame(finished = false) {
  state.running = false;
  if (audio.engGain && audio.ctx) {
    const t = audio.ctx.currentTime;
    audio.engGain.gain.setTargetAtTime(0, t, 0.08);
    audio.nitroGain.gain.setTargetAtTime(0, t, 0.05);
    audio.skidGain.gain.setTargetAtTime(0, t, 0.05);
  }
  if (state.score > state.bestScore) {
    state.bestScore = Math.floor(state.score);
    localStorage.setItem('turbo_race_best', String(state.bestScore));
  }
  document.getElementById('endTitle').textContent = finished ? '🏁 RACE FINISHED!' : '💥 WRECKED';
  document.getElementById('finalTime').textContent = formatRaceTime(state.raceTime);
  document.getElementById('bestLapVal').textContent = state.bestLap > 0 ? formatRaceTime(state.bestLap) : '--:--.-';
  document.getElementById('finalPos').textContent = hudCache.pos.replace('POS ', '') || '1/6';
  document.getElementById('finalDist').textContent = `${(state.distance / 1000).toFixed(2)} KM`;
  hud.classList.add('hidden');
  gameOverOverlay.classList.remove('hidden');
}

document.getElementById('startBtn').addEventListener('click', startGame);
document.getElementById('restartBtn').addEventListener('click', startGame);

function spawnTraffic() {
  const slot = traffic.find((t) => !t.active);
  if (!slot) return;
  const lane = LANE_X[Math.floor(Math.random() * LANE_X.length)];
  const spawnZ = state.playerZ - 160;
  const tooClose = traffic.some((t) => t.active && Math.abs(t.z - spawnZ) < 18 && Math.abs(t.laneOffset - lane) < 1.8);
  if (tooClose) return;

  slot.active = true;
  slot.laneOffset = lane;
  slot.z = spawnZ;
  slot.speed = 18 + Math.random() * 14;
  slot.passed = false;
  slot.mesh.group.visible = true;
}

/** Frame-rate independent exponential damping to prevent FPS-dependent jitter. */
function damp(a, b, lambda, dt) {
  return THREE.MathUtils.lerp(a, b, 1 - Math.exp(-lambda * dt));
}

/** 60 Hz Fixed-Timestep Physics Step (Vehicle, 4-Wheel Suspension, ABS/TCS, AI Opponents) */
function stepPhysics(dt) {
  state.raceTime += dt;
  const difficultyBonus = Math.min(state.distance * 0.004, 14);
  const canBoost = state.nitro > (state.boostBlend > 0.2 ? 0.5 : 8);
  const usingNitro = input.boost && canBoost;
  if (usingNitro) {
    state.nitro = Math.max(0, state.nitro - dt * 32);
  } else {
    state.nitro = Math.min(100, state.nitro + dt * 6);
  }
  state.boostBlend = damp(state.boostBlend, usingNitro ? 1.0 : 0.0, 6.5, dt);
  if (state.invulnTimer > 0) state.invulnTimer -= dt;

  const offRoad = Math.abs(state.laneOffset) > ROAD_WIDTH / 2 - 0.85;

  // 1) VEHICLE PHYSICS: Mass (1480kg), Downforce, Wet/Dry Friction, ABS & TCS
  const VEHICLE_MASS = 1480;
  const downforce = 0.65 * state.speed * state.speed;
  const normalLoad = VEHICLE_MASS * 9.81 + downforce;
  const dryMu = offRoad ? 0.56 : 0.86;
  const surfaceMu = state.rain ? dryMu * 0.78 : dryMu;
  const maxTireForce = normalLoad * surfaceMu;

  const throttle = usingNitro ? 1.0 : input.up ? 1.0 : 0.0;
  if (state.shiftTimer > 0) state.shiftTimer = Math.max(0, state.shiftTimer - dt);

  const GEAR_MAX_KMH = [0, 58, 108, 158, 208, 256, 340];
  const GEAR_TORQUE = [1.0, 1.48, 1.24, 1.06, 0.92, 0.80, 0.70];
  const kmhNow = state.speed * 3.6;
  if (state.gear < 6 && kmhNow >= GEAR_MAX_KMH[state.gear]) {
    state.gear++;
    state.shiftTimer = 0.09;
    playShiftPop();
  } else if (state.gear > 1 && kmhNow < GEAR_MAX_KMH[state.gear - 1] - 10) {
    state.gear--;
    playDownshiftBlip();
  }

  const gearLow = Math.max(0, GEAR_MAX_KMH[state.gear - 1] - 12);
  const gearHigh = GEAR_MAX_KMH[state.gear];
  const targetRpm = THREE.MathUtils.clamp((kmhNow - gearLow) / Math.max(1, gearHigh - gearLow), 0.14, 1.0);
  state.rpm = damp(state.rpm, targetRpm, 12, dt);

  const shiftCut = state.shiftTimer > 0 ? 0.25 : 1.0;
  const drivePower = (usingNitro ? 58 : 38) * GEAR_TORQUE[state.gear] * (offRoad ? 0.72 : 1.0);
  const dragCoeff = 0.0038;
  const rollCoeff = offRoad ? 0.45 : 0.11;

  // ABS: Modulates brake pressure at 14 Hz above 25 km/h to prevent tire lockup on gravel/wet road
  const absTriggered = input.down && state.speed > 7 && (state.rain || offRoad || state.speed > 28);
  state.absActive = absTriggered;
  const absPulse = absTriggered ? 0.82 + 0.18 * Math.sin(state.raceTime * 88) : 1.0;
  const brakeForce = input.down ? 44 * absPulse * (state.rain ? 0.84 : 1.0) : 0;

  const topSpeed = state.baseMaxSpeed + difficultyBonus * 0.4 + (usingNitro ? 18 : 0);
  const rawDriveForce = input.down ? 0 : throttle * shiftCut * drivePower * Math.max(0.12, 1 - (state.speed / (topSpeed * 1.18)) ** 2);
  const lateralLoadEst = Math.abs(state.vx * state.yawRate) * VEHICLE_MASS;
  const tractionAvail = Math.sqrt(Math.max(0.25, 1 - Math.min(0.65, (lateralLoadEst / maxTireForce) ** 2)));

  // TCS: Limits excessive wheelspin on wet/gravel launches or corner exits
  const spinExcess = throttle > 0.5 && ((state.rain && state.speed < 28) || Math.abs(state.slipAngle) > 0.07 || offRoad);
  state.tcsActive = spinExcess && state.speed > 2;
  const tcsTrim = state.tcsActive ? 0.82 : 1.0;
  const engineForce = rawDriveForce * tractionAvail * tcsTrim;

  const netAccel = engineForce - dragCoeff * state.speed * state.speed - rollCoeff * state.speed - brakeForce;
  state.accel = damp(state.accel, netAccel, 8, dt);
  state.speed = THREE.MathUtils.clamp(state.speed + netAccel * dt, 0, topSpeed);

  // 2) FORCE FEEDBACK & BICYCLE-MODEL STEERING (ABS preserves steering authority under braking!)
  const steerInput = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  const maxSteer = 0.28 / (1 + state.speed * 0.018);
  const ffbResistance = 1 + Math.min(0.55, Math.abs(state.slipAngle) * 2.2 + state.speed * 0.008);
  const steerLambda = steerInput !== 0 ? 4.8 / ffbResistance : 6.5;
  state.steerAngle = damp(state.steerAngle, -steerInput * maxSteer, steerLambda, dt);

  const wheelbase = 2.6;
  const targetYawRate = (state.speed / wheelbase) * Math.tan(state.steerAngle) * (state.rain ? 0.50 : 0.56);
  const selfAlign = steerInput === 0 ? -state.heading * (2.2 + state.speed * 0.03) : 0;
  state.yawRate = damp(state.yawRate, targetYawRate + selfAlign, 6.5, dt);
  state.heading = THREE.MathUtils.clamp(state.heading + state.yawRate * dt, -0.42, 0.42);

  // Tire Grip & Slip Angle (reduced grip in rain)
  const desiredVx = -Math.sin(state.heading) * state.speed;
  const baseGrip = offRoad ? 3.1 : 5.5;
  const tireGrip = state.rain ? baseGrip * 0.72 : baseGrip;
  const prevVx = state.vx;
  state.vx = damp(state.vx, desiredVx, tireGrip, dt);
  const lateralAccel = (state.vx - prevVx) / Math.max(dt, 0.001);
  state.slipAngle = state.speed > 3 ? Math.atan2(state.vx, state.speed) + state.heading : 0;

  state.laneOffset += state.vx * dt;
  const shoulderLimit = ROAD_WIDTH / 2 - 0.65;
  if (state.laneOffset > shoulderLimit) {
    state.laneOffset = shoulderLimit;
    state.vx = -Math.abs(state.vx) * 0.35;
    state.heading = Math.min(state.heading, 0.08);
    state.speed = Math.max(12, state.speed * 0.94);
    state.suspVel += 1.2;
    if (navigator.vibrate) try { navigator.vibrate(14); } catch {}
  } else if (state.laneOffset < -shoulderLimit) {
    state.laneOffset = -shoulderLimit;
    state.vx = Math.abs(state.vx) * 0.35;
    state.heading = Math.max(state.heading, -0.08);
    state.speed = Math.max(12, state.speed * 0.94);
    state.suspVel += 1.2;
    if (navigator.vibrate) try { navigator.vibrate(14); } catch {}
  }

  // Advance along curved road
  const dz = Math.cos(state.heading) * state.speed * dt;
  state.playerZ -= dz;
  state.distance += dz;
  state.score += dz * 0.6;

  // Lap Gate & 3-Lap Race Completion Check
  const nextLapDist = state.lap * LAP_DISTANCE;
  if (state.distance >= nextLapDist) {
    const lapTime = state.raceTime - state.lapStartTime;
    state.lapStartTime = state.raceTime;
    if (state.bestLap === 0 || lapTime < state.bestLap) {
      state.bestLap = lapTime;
      localStorage.setItem('cedar_best_lap', String(lapTime));
    }
    if (state.lap >= TOTAL_LAPS) {
      endGame(true);
      return;
    }
    lapToast.textContent = `LAP ${state.lap} · ${formatRaceTime(lapTime)}`;
    lapToast.classList.remove('hidden');
    state.toastTimer = 2.6;
    state.lap += 1;
    updateLapArch(state.lap);
  }
  if (state.toastTimer > 0) {
    state.toastTimer -= dt;
    if (state.toastTimer <= 0) lapToast.classList.add('hidden');
  }

  const pRoadX = getRoadX(state.playerZ);
  const pRoadY = getRoadY(state.playerZ);

  // 3) FOUR-WHEEL SPRING-DAMPER SUSPENSION SYSTEM
  const yFront = getRoadY(state.playerZ - 1.28);
  const yRear = getRoadY(state.playerZ + 1.28);
  const roadCurv = (yFront - 2 * pRoadY + yRear);
  const gravelBump = (Math.sin(state.playerZ * 1.9) * 0.016 + Math.sin(state.playerZ * 4.7) * 0.009)
    * (offRoad ? 3.2 : 1.0)
    * Math.min(1, state.speed / 12);
  const suspTargetY = gravelBump - roadCurv * Math.min(1.8, (state.speed * state.speed) * 0.0012);

  state.suspVel += (140 * (suspTargetY - state.suspY) - 17 * state.suspVel) * dt;
  state.suspY = THREE.MathUtils.clamp(state.suspY + state.suspVel * dt, -0.14, 0.14);

  const pitchTarget = THREE.MathUtils.clamp(state.accel * 0.0032 - roadCurv * 0.14, -0.07, 0.07);
  state.pitchVel += (110 * (pitchTarget - state.suspPitch) - 15 * state.pitchVel) * dt;
  state.suspPitch = THREE.MathUtils.clamp(state.suspPitch + state.pitchVel * dt, -0.08, 0.08);

  const rollTarget = THREE.MathUtils.clamp(lateralAccel * 0.0048 + state.yawRate * 0.055, -0.12, 0.12);
  state.rollVel += (115 * (rollTarget - state.suspRoll) - 15 * state.rollVel) * dt;
  state.suspRoll = THREE.MathUtils.clamp(state.suspRoll + state.rollVel * dt, -0.13, 0.13);

  // Individual 4-wheel travel offsets (front-left, front-right, rear-left, rear-right)
  state.wheelHeightFL = yFront - pRoadY - state.suspRoll * 0.45 - state.suspPitch * 0.6;
  state.wheelHeightFR = yFront - pRoadY + state.suspRoll * 0.45 - state.suspPitch * 0.6;
  state.wheelHeightRL = yRear - pRoadY - state.suspRoll * 0.45 + state.suspPitch * 0.6;
  state.wheelHeightRR = yRear - pRoadY + state.suspRoll * 0.45 + state.suspPitch * 0.6;

  // 4) WHEEL PHYSICS & GRAVEL DUST
  const launchSpin = throttle * Math.max(0, 1 - state.speed / 24) * (state.tcsActive ? 5.5 : 10);
  state.wheelspin = damp(state.wheelspin, launchSpin, 8, dt);
  const lockFactor = input.down && state.speed > 4 ? (state.absActive ? 0.72 : 0.35) : 1.0;
  state.wheelAngle -= (dz * 1.45 * lockFactor) + state.wheelspin * dt;

  // 5) AI OPPONENTS: Curve braking, lane weaving & rubber-banding competitive pace
  for (let i = 0; i < traffic.length; i++) {
    const t = traffic[i];
    if (!t.active) continue;

    const curveAhead = Math.abs(getRoadAngleY(t.z - 16) - getRoadAngleY(t.z));
    const cornerSlow = Math.max(0.68, 1 - curveAhead * 1.4);
    const relDist = t.z - state.playerZ; // negative = AI is ahead
    // Subtle competitive rubber-banding so AI stays fun to race without teleporting
    const paceMod = relDist < -140 ? 0.82 : relDist > 50 ? 1.15 : 1.0;
    const targetAiSpeed = t.baseCruise * cornerSlow * paceMod * (state.rain ? 0.88 : 1.0);
    t.speed = damp(t.speed, targetAiSpeed, 2.2, dt);
    t.z -= t.speed * dt;

    t.laneTimer -= dt;
    if (t.laneTimer <= 0) {
      t.laneTimer = 2.0 + Math.random() * 2.5;
      t.targetLane = LANE_X[Math.floor(Math.random() * LANE_X.length)];
    }
    t.laneOffset = damp(t.laneOffset, t.targetLane, 2.8, dt);

    // Keep AI looping seamlessly relative to long stretches if left far behind
    if (t.z > state.playerZ + 65) {
      t.z = state.playerZ - 145 - Math.random() * 40;
      t.passed = false;
    }

    if (
      state.invulnTimer <= 0 &&
      Math.abs(t.laneOffset - state.laneOffset) < 1.65 &&
      Math.abs(t.z - state.playerZ) < 3.75
    ) {
      const hitX = getRoadX(state.playerZ) + (state.laneOffset + t.laneOffset) * 0.5;
      spawnSparks(hitX, pRoadY, state.playerZ - 1.5);
      playCrashSound();
      if (navigator.vibrate) try { navigator.vibrate([45, 25, 45]); } catch {}
      // Elastic side-bump + slow down instead of erasing rival
      const pushDir = state.laneOffset <= t.laneOffset ? -1 : 1;
      state.vx = pushDir * 7.5;
      t.targetLane = THREE.MathUtils.clamp(t.laneOffset - pushDir * 2.4, -2.5, 2.5);
      state.speed = Math.max(12, state.speed * 0.52);
      t.speed = Math.max(14, t.speed * 0.65);
      state.lives -= 1;
      state.invulnTimer = 1.6;
      if (state.lives <= 0) {
        endGame(false);
        return;
      }
    }
  }
}

/** Per-frame visual sync, InstancedMesh recycle, particles, weather, audio & HUD */
function renderFrameUpdate(dt) {
  const pRoadX = getRoadX(state.playerZ);
  const pRoadY = getRoadY(state.playerZ);
  const roadYaw = getRoadAngleY(state.playerZ);
  const roadSlope = getRoadSlopeX(state.playerZ);
  const offRoad = Math.abs(state.laneOffset) > ROAD_WIDTH / 2 - 0.85;
  const usingNitro = input.boost && state.nitro > 0.5;
  const throttle = usingNitro ? 1.0 : input.up ? 1.0 : 0.0;

  // Apply physics state to player mesh & 4-wheel suspension
  playerMesh.group.position.set(pRoadX + state.laneOffset, pRoadY + 0.04 + state.suspY, state.playerZ);
  playerMesh.group.rotation.y = roadYaw + state.heading;
  playerMesh.group.rotation.x = roadSlope;
  playerMesh.group.visible = state.invulnTimer <= 0 || Math.floor(state.invulnTimer * 14) % 2 === 0;
  playerMesh.bodyGroup.rotation.x = state.suspPitch;
  playerMesh.bodyGroup.rotation.z = state.suspRoll;

  for (const pivot of playerMesh.frontWheelPivots) pivot.rotation.y = state.steerAngle * 1.45;
  for (const w of playerMesh.wheels) w.rotation.x = state.wheelAngle;
  if (playerMesh.steeringWheel) playerMesh.steeringWheel.rotation.z = -state.steerAngle * 2.3;

  // Apply independent 4-wheel suspension travel (FL, FR, RL, RR)
  const wOffsets = [state.wheelHeightFL, state.wheelHeightFR, state.wheelHeightRL, state.wheelHeightRR];
  for (let i = 0; i < playerMesh.wheelSteerHolders.length && i < 4; i++) {
    const h = playerMesh.wheelSteerHolders[i];
    h.position.y = h.userData.baseY + THREE.MathUtils.clamp(wOffsets[i], -0.06, 0.06);
  }

  // Gravel Dust particles
  const isSkidding = Math.abs(state.slipAngle) > 0.055 || (offRoad && state.speed > 10) || state.wheelspin > 3.5 || (input.down && state.speed > 18);
  if (isSkidding && state.speed > 4) {
    const carWorldX = pRoadX + state.laneOffset;
    const sinY = Math.sin(roadYaw + state.heading);
    const cosY = Math.cos(roadYaw + state.heading);
    for (const sideX of [-0.9, 0.9]) {
      const rx = carWorldX + sideX * cosY + 1.5 * sinY;
      const rz = state.playerZ - sideX * sinY + 1.5 * cosY;
      spawnDustPuff(rx, pRoadY, rz, state.vx * 0.25, state.speed * 0.12);
    }
  }
  for (let i = 0; i < DUST_COUNT; i++) {
    const p = dustPool[i];
    if (!p.active) continue;
    p.life -= dt;
    if (p.life <= 0) {
      p.active = false;
      dustPositions[i * 3 + 1] = -50;
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    p.vy -= 1.6 * dt;
    dustPositions[i * 3] = p.x;
    dustPositions[i * 3 + 1] = p.y;
    dustPositions[i * 3 + 2] = p.z;
  }
  dustGeo.attributes.position.needsUpdate = true;

  // Collision Sparks update
  let sparksDirty = false;
  for (let i = 0; i < SPARK_COUNT; i++) {
    const p = sparkPool[i];
    if (!p.active) continue;
    sparksDirty = true;
    p.life -= dt;
    if (p.life <= 0) {
      p.active = false;
      sparkPositions[i * 3 + 1] = -50;
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    p.vy -= 18 * dt;
    sparkPositions[i * 3] = p.x;
    sparkPositions[i * 3 + 1] = p.y;
    sparkPositions[i * 3 + 2] = p.z;
  }
  if (sparksDirty) sparkGeo.attributes.position.needsUpdate = true;

  // Rain streaks update
  if (state.rain) {
    const rPos = rainGeo.attributes.position;
    const baseX = pRoadX + state.laneOffset;
    const baseY = pRoadY;
    const baseZ = state.playerZ;
    for (let i = 0; i < RAIN_COUNT; i++) {
      const d = rainDrops[i];
      d.y -= 28 * dt;
      d.z += state.speed * dt * 0.75;
      if (d.y < -1) {
        d.y = 14 + Math.random() * 5;
        d.x = (Math.random() - 0.5) * 32;
        d.z = -4 - Math.random() * 42;
      }
      if (d.z > 6) d.z = -38 - Math.random() * 8;
      const wx = baseX + d.x;
      const wy = baseY + d.y;
      const wz = baseZ + d.z;
      rPos.setXYZ(i * 2, wx, wy, wz);
      rPos.setXYZ(i * 2 + 1, wx - 0.1, wy - 1.55, wz + 0.45);
    }
    rPos.needsUpdate = true;
  }

  // Recycle forest road segments ahead
  for (const seg of segments) {
    if (seg.segZ - state.playerZ > SEGMENT_LEN) {
      let minSegZ = Infinity;
      for (const s of segments) if (s.segZ < minSegZ) minSegZ = s.segZ;
      updateSegmentAt(seg, minSegZ - SEGMENT_LEN);
    }
  }

  // Update AI rival meshes & radar dots
  let nearestAhead = Infinity;
  let carsAheadCount = 0;
  for (let i = 0; i < traffic.length; i++) {
    const t = traffic[i];
    const dotEl = radarDotEls[i];
    if (!t.active) {
      if (dotEl.style.display !== 'none') dotEl.style.display = 'none';
      continue;
    }
    t.mesh.group.position.set(getRoadX(t.z) + t.laneOffset, getRoadY(t.z) + 0.04, t.z);
    t.mesh.group.rotation.y = getRoadAngleY(t.z);
    t.mesh.group.rotation.x = getRoadSlopeX(t.z);
    for (const w of t.mesh.wheels) w.rotation.x -= t.speed * dt * 1.4;

    const relZ = state.playerZ - t.z;
    if (relZ > 0) {
      carsAheadCount++;
      if (relZ < nearestAhead) nearestAhead = relZ;
    }
    if (relZ > -30 && relZ < 150) {
      const topPct = 100 - ((relZ + 30) / 180) * 100;
      const leftPct = THREE.MathUtils.clamp(((t.laneOffset + ROAD_WIDTH / 2) / ROAD_WIDTH) * 100, 12, 88);
      dotEl.style.display = 'block';
      dotEl.style.left = `${leftPct}%`;
      dotEl.style.top = `${topPct}%`;
    } else if (dotEl.style.display !== 'none') {
      dotEl.style.display = 'none';
    }
  }

  // 5) CAMERA SHAKE & MOTION: Spring-coupled chase camera + smooth harmonic high-speed vibration
  const baseFov = state.camMode === 2 ? 76 : state.camMode === 1 ? 54 : 58;
  const targetFov = baseFov + state.boostBlend * 14 + Math.min(8, (state.speed / 76) * 7);
  camera.fov = damp(camera.fov, targetFov, 7, dt);
  camera.updateProjectionMatrix();

  const targetBias = THREE.MathUtils.clamp(state.accel * 0.015, -0.35, 0.55) + state.boostBlend * 0.55;
  state.camForwardBias = damp(state.camForwardBias, targetBias, 6, dt);

  const nowSec = performance.now() * 0.001;
  const vibScale = Math.max(0, (state.speed - 24) / 52) * (offRoad ? 2.4 : 1.0);
  const vibX = Math.sin(nowSec * 23) * 0.007 * vibScale;
  const vibY = Math.cos(nowSec * 31) * 0.005 * vibScale + state.suspY * 0.42;

  if (state.camMode === 0) {
    const camZ = state.playerZ + 5.5 + state.camForwardBias;
    const targetCamY = Math.max(getRoadY(camZ) + 2.2, getRoadY(state.playerZ) + 1.95) + vibY;
    camera.position.x = damp(camera.position.x, getRoadX(camZ) + state.laneOffset * 0.76 - state.heading * 0.85, 5.5, dt) + vibX;
    camera.position.y = damp(camera.position.y, targetCamY, 11.5, dt);
    camera.position.z = camZ;
    const lookZ = state.playerZ - 18;
    camera.lookAt(getRoadX(lookZ) + state.laneOffset * 0.45 - state.heading * 2.2, getRoadY(lookZ) + 1.15 - state.suspPitch * 1.4, lookZ);
    camera.rotation.z = damp(camera.rotation.z, -state.vx * 0.0032 - state.suspRoll * 0.15, 6, dt);
  } else if (state.camMode === 1) {
    const camZ = state.playerZ + 8.6 + state.camForwardBias * 0.7;
    const targetCamY = Math.max(getRoadY(camZ) + 4.2, getRoadY(state.playerZ) + 3.8) + vibY * 0.5;
    camera.position.x = damp(camera.position.x, getRoadX(camZ) + state.laneOffset * 0.65, 8.5, dt) + vibX * 0.6;
    camera.position.y = damp(camera.position.y, targetCamY, 11.0, dt);
    camera.position.z = camZ;
    const lookZ = state.playerZ - 14;
    camera.lookAt(getRoadX(lookZ) + state.laneOffset * 0.4, getRoadY(lookZ) + 1.1, lookZ);
  } else {
    // True First-Person Driver Cockpit Camera positioned right behind steering wheel & windshield
    const eye = playerMesh.cockpitEye;
    const sinY = Math.sin(roadYaw + state.heading);
    const cosY = Math.cos(roadYaw + state.heading);
    const wx = pRoadX + state.laneOffset + eye.x * cosY + eye.z * sinY;
    const wz = state.playerZ - eye.x * sinY + eye.z * cosY;
    const wy = pRoadY + 0.04 + state.suspY + eye.y + vibY * 0.4;
    camera.position.set(wx + vibX * 0.4, wy, wz);
    const lookZ = state.playerZ - 28;
    camera.lookAt(getRoadX(lookZ) + state.laneOffset * 0.75 - state.heading * 8.0, getRoadY(lookZ) + 0.90 - state.suspPitch * 2.2, lookZ);
    camera.rotation.z = damp(camera.rotation.z, state.suspRoll * 0.35 - state.vx * 0.002, 10, dt);
  }
  if (playerMesh.glassMat) playerMesh.glassMat.opacity = state.camMode === 2 ? 0.14 : 0.38;

  if (hudCache.boost !== usingNitro) {
    hudCache.boost = usingNitro;
    nitroVignette.classList.toggle('active', usingNitro);
  }

  // Pooled HUD Updates
  const pLeftPct = THREE.MathUtils.clamp(((state.laneOffset + ROAD_WIDTH / 2) / ROAD_WIDTH) * 100, 12, 88);
  radarPlayer.style.left = `${pLeftPct}%`;

  const posStr = `POS ${Math.max(1, Math.min(6, 1 + carsAheadCount))}/6`;
  if (hudCache.pos !== posStr) {
    hudCache.pos = posStr;
    posVal.textContent = posStr;
  }

  const gapStr = nearestAhead < Infinity ? `▲ +${Math.round(nearestAhead)}m` : 'CLEAR';
  if (hudCache.gap !== gapStr) {
    hudCache.gap = gapStr;
    rivalGap.textContent = gapStr;
  }

  // Anchor shadow frustum, sunbeams & car SpotLight to player car
  const carWorldX = pRoadX + state.laneOffset;
  sun.position.set(carWorldX + sunOffsetVec[0], pRoadY + sunOffsetVec[1], state.playerZ + sunOffsetVec[2]);
  sun.target.position.set(carWorldX, pRoadY, state.playerZ - 12);

  sunbeamsGroup.position.set(pRoadX, pRoadY, state.playerZ);
  if (sunbeamsGroup.visible) {
    sunbeamMat.opacity = activePreset.beamOpacity * (0.88 + 0.12 * Math.sin(windTimeUniform.value * 0.9));
    pollenPoints.position.set(pRoadX, pRoadY, state.playerZ);
    const pArr = pollenGeo.attributes.position.array;
    for (let i = 0; i < POLLEN_COUNT; i++) {
      const s = pollenSeeds[i];
      pArr[i * 3] = s.x + Math.sin(windTimeUniform.value * 0.8 + s.phase) * 0.65;
      pArr[i * 3 + 1] = s.y + Math.cos(windTimeUniform.value * 0.65 + s.phase) * 0.35;
    }
    pollenGeo.attributes.position.needsUpdate = true;
  }
  headLight.position.set(carWorldX, pRoadY + 0.72, state.playerZ - 1.9);
  headLight.target.position.set(
    getRoadX(state.playerZ - 26) + state.laneOffset * 0.75,
    getRoadY(state.playerZ - 26) + 0.2,
    state.playerZ - 26
  );

  // Clouds drift & Lightning strike flash
  cloudsGroup.position.set(pRoadX, pRoadY, state.playerZ);
  for (const c of cloudItems) {
    c.sprite.position.x += c.speed * dt;
    if (c.sprite.position.x > 48) c.sprite.position.x = -48;
  }

  state.lightningTimer -= dt;
  if (state.lightningTimer <= 0) {
    state.lightningTimer = (state.lightMode === 2 ? 3.0 : 5.5) + Math.random() * 4.5;
    state.lightningFlash = 0.28;
    const boltZ = state.playerZ - 75 - Math.random() * 55;
    rebuildLightningBolt(getRoadX(boltZ) + (Math.random() - 0.5) * 18, pRoadY + 34, boltZ);
    playThunderSound();
  }
  if (state.lightningFlash > 0) {
    state.lightningFlash = Math.max(0, state.lightningFlash - dt);
    const pulse = state.lightningFlash > 0.16 ? 1.0 : state.lightningFlash > 0.1 ? 0.25 : state.lightningFlash * 8.0;
    boltMat.opacity = pulse;
    hemiLight.intensity = activePreset.hemiInt + pulse * 1.45;
    cloudMat.color.setHex(activePreset.cloudColor).lerp(new THREE.Color(0xdaf0ff), pulse * 0.75);
  } else if (boltMat.opacity > 0) {
    boltMat.opacity = 0;
    hemiLight.intensity = activePreset.hemiInt;
    cloudMat.color.setHex(activePreset.cloudColor);
  }

  // Keep Sky Dome centered on camera
  skyDome.position.copy(camera.position);

  // Taillights, 3rd brake bar, reverse LEDs & steering shift indicator LEDs
  const targetTailOpacity = input.down ? 0.98 : state.lightMode === 2 ? 0.78 : 0.42;
  tailGlowMat.opacity = THREE.MathUtils.lerp(tailGlowMat.opacity, targetTailOpacity, dt * 12);
  playerTailLensMat.emissiveIntensity = input.down ? 3.8 : state.lightMode === 2 ? 1.8 : 0.9;
  playerBrakeStripMat.emissiveIntensity = input.down ? 4.4 : 0.15;
  reverseLampMat.emissiveIntensity = input.down && state.speed < 2.5 ? 3.2 : 0.05;
  shiftLedMat.emissiveIntensity = state.rpm > 0.78 ? 3.5 : 0.1;

  const kmh = Math.round(state.speed * 3.6);
  const gear = state.gear;
  const lapStr = `LAP ${Math.min(TOTAL_LAPS, state.lap)}/${TOTAL_LAPS}`;
  const timeStr = formatRaceTime(state.raceTime);
  const distStr = `${(state.distance / 1000).toFixed(2)} KM`;
  const livesStr = '♥'.repeat(Math.max(0, state.lives));
  const nitroInt = Math.round(state.nitro);

  if (hudCache.lap !== lapStr) {
    hudCache.lap = lapStr;
    lapVal.textContent = lapStr;
  }
  if (hudCache.time !== timeStr) {
    hudCache.time = timeStr;
    timeVal.textContent = timeStr;
  }
  if (hudCache.dist !== distStr) {
    hudCache.dist = distStr;
    distVal.textContent = distStr;
  }
  if (hudCache.lives !== livesStr) {
    hudCache.lives = livesStr;
    livesVal.textContent = livesStr;
  }
  if (hudCache.kmh !== kmh) {
    hudCache.kmh = kmh;
    speedVal.textContent = kmh;
  }
  if (hudCache.gear !== gear) {
    hudCache.gear = gear;
    gearBadge.textContent = String(gear);
  }
  if (hudCache.nitro !== nitroInt) {
    hudCache.nitro = nitroInt;
    nitroBar.style.width = `${state.nitro}%`;
    nitroPct.textContent = `${nitroInt}%`;
  }

  // Update RPM bar, ABS/TCS badges, Force-Feedback Steering Needle & Slip State
  const rpmPct = Math.round(state.rpm * 100);
  if (hudCache.rpm !== rpmPct) {
    hudCache.rpm = rpmPct;
    rpmBar.style.width = `${rpmPct}%`;
  }
  if (hudCache.abs !== state.absActive) {
    hudCache.abs = state.absActive;
    absBadge.classList.toggle('on', state.absActive);
  }
  if (hudCache.tcs !== state.tcsActive) {
    hudCache.tcs = state.tcsActive;
    tcsBadge.classList.toggle('on', state.tcsActive);
  }
  const needlePct = THREE.MathUtils.clamp(50 - (state.steerAngle / 0.28) * 44, 8, 92);
  steerNeedle.style.left = `${needlePct}%`;
  const slipStr = state.rain && !offRoad ? 'WET' : offRoad ? 'GRAVEL' : Math.abs(state.slipAngle) > 0.055 ? 'DRIFT' : 'GRIP';
  if (hudCache.slipState !== slipStr) {
    hudCache.slipState = slipStr;
    slipTag.textContent = slipStr;
    slipTag.classList.toggle('drifting', slipStr !== 'GRIP');
  }

  // 6) ENGINE SOUND SIMULATION: Multi-harmonic V8 + load filter + slip-driven gravel skid
  if (audio.ctx && audio.ctx.state === 'running') {
    const now = audio.ctx.currentTime;
    const gearRpm = state.rpm;
    const baseHz = 38 + gearRpm * 92 + state.boostBlend * 24 + throttle * 10;
    audio.engOsc1.frequency.setTargetAtTime(baseHz, now, 0.035);
    audio.engOsc2.frequency.setTargetAtTime(baseHz * 2.01, now, 0.035);
    audio.engOscSub.frequency.setTargetAtTime(baseHz * 0.5, now, 0.035);
    audio.engFilter.frequency.setTargetAtTime(160 + gearRpm * 640 + state.boostBlend * 340 + throttle * 180, now, 0.04);
    audio.engGain.gain.setTargetAtTime(0.15 + gearRpm * 0.14 + throttle * 0.11, now, 0.04);

    audio.nitroGain.gain.setTargetAtTime(state.boostBlend * 0.28, now, 0.05);
    audio.nitroFilter.frequency.setTargetAtTime(800 + state.boostBlend * 900, now, 0.06);

    const skidAmt = isSkidding && state.speed > 4
      ? THREE.MathUtils.clamp(Math.abs(state.slipAngle) * 1.4 + (offRoad ? 0.12 : 0.05) + state.wheelspin * 0.012, 0, 0.22)
      : 0;
    audio.skidGain.gain.setTargetAtTime(skidAmt, now, 0.04);
    audio.skidFilter.frequency.setTargetAtTime(offRoad ? 900 : 1450, now, 0.05);
  }
}

window.addEventListener('resize', syncSize);
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(syncSize).observe(canvas);
}

const timer = new THREE.Timer();
timer.connect(document);

const FIXED_DT = 1 / 60;
let physicsAccum = 0;
let avgFrameDt = 0.016;
let lowPerfFrames = 0;
let shadowFrameIdx = 0;

window.__perfStats = () => ({
  calls: renderer.info.render.calls,
  triangles: renderer.info.render.triangles,
  geometries: renderer.info.memory.geometries,
  textures: renderer.info.memory.textures,
  dpr: renderer.getPixelRatio(),
  fps: Math.round(1 / Math.max(0.001, avgFrameDt)),
});

renderer.setAnimationLoop(() => {
  syncSize();
  timer.update();
  const dt = Math.min(Math.max(timer.getDelta(), 0), 0.1);
  windTimeUniform.value += dt;

  // Adaptive Mobile Quality: drop real-time shadows and scale DPR if sustained < 28 FPS
  avgFrameDt = damp(avgFrameDt, dt, 2, dt);
  if (avgFrameDt > 0.036) {
    lowPerfFrames++;
    if (sun.castShadow && lowPerfFrames > 60) sun.castShadow = false;
    else if (renderer.getPixelRatio() > 0.8 && lowPerfFrames > 110) renderer.setPixelRatio(0.8);
  } else {
    lowPerfFrames = 0;
  }

  if (state.running) {
    physicsAccum += dt;
    let steps = 0;
    while (physicsAccum >= FIXED_DT && steps < 4) {
      stepPhysics(FIXED_DT);
      physicsAccum -= FIXED_DT;
      steps++;
    }
    if (state.running) renderFrameUpdate(dt);
  } else {
    const t = performance.now() * 0.0004;
    const pz = state.playerZ;
    const px = getRoadX(pz);
    const py = getRoadY(pz);
    playerMesh.group.position.set(px, py, pz);
    playerMesh.group.rotation.y = getRoadAngleY(pz);
    playerMesh.group.rotation.x = getRoadSlopeX(pz);
    camera.position.set(px + Math.sin(t) * 5.0, py + 2.4, pz + Math.cos(t) * 5.6);
    camera.lookAt(px, py + 0.85, pz);
    skyDome.position.copy(camera.position);
  }
  if (sun.castShadow && (shadowFrameIdx++ & 1) === 0) {
    renderer.shadowMap.needsUpdate = true;
  }
  renderer.render(scene, camera);
});
