'use client';

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import audioEngine from '@/lib/audioEngine';
import { isTauri } from '@/lib/platform';
import { useMonolithStore } from '@/lib/store';

interface WebGLVisualizerProps {
  fullscreen?: boolean;
  mini?: boolean;
  paused?: boolean;
  className?: string;
}

// Compact 3D Simplex Noise implementation in GLSL
const SIMPLEX_NOISE_GLSL = `
vec4 permute(vec4 x){return mod(((x*34.0)+1.0)*x, 289.0);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}

float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);

  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);

  vec3 x1 = x0 - i1 + 1.0 * C.xxx;
  vec3 x2 = x0 - i2 + 2.0 * C.xxx;
  vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;

  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));

  float n_ = 0.142857142857;
  vec3  ns = n_ * D.wyz - D.xzx;

  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);

  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);

  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);

  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);

  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));

  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);

  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2, p2), dot(p3,p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;

  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
`;

const VERTEX_SHADER = `
${SIMPLEX_NOISE_GLSL}

uniform float uTime;
uniform float uBass;
uniform float uMid;
uniform float uHigh;

varying vec3 vNormal;
varying vec3 vPosition;
varying float vDisplacement;

void main() {
  vNormal = normalize(normalMatrix * normal);

  // Audio-reactive simplex noise displacement (vivid bass + mid breathing)
  vec3 noiseCoord = normal * (1.75 + uMid * 1.65) + vec3(uTime * 0.42);
  float n = snoise(noiseCoord);

  float displacement = n * (0.18 + uBass * 1.02 + uMid * 0.32) + sin(position.y * 4.0 + uTime * 1.8) * (0.06 + uHigh * 0.22);
  vDisplacement = displacement;

  vec3 newPosition = position + normal * displacement;
  vPosition = (modelViewMatrix * vec4(newPosition, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(newPosition, 1.0);
}
`;

const FRAGMENT_SHADER = `
uniform float uTime;
uniform float uBass;
uniform float uMid;
uniform float uHigh;
uniform vec3 uAccent;
uniform vec3 uAccentSecondary;

varying vec3 vNormal;
varying vec3 vPosition;
varying float vDisplacement;

void main() {
  vec3 viewDir = normalize(-vPosition);
  vec3 norm = normalize(vNormal);

  // Fresnel rim + ridge energy calculation
  float NdotV = max(dot(viewDir, norm), 0.0);
  float fresnel = pow(1.0 - NdotV, 2.4);
  float ridge = smoothstep(0.05, 0.72, abs(vDisplacement));

  vec3 coreColor = uAccentSecondary * (0.08 + uBass * 0.14);
  vec3 rimColor = mix(uAccentSecondary, uAccent, clamp(0.45 + ridge * 0.55, 0.0, 1.0));

  float rimIntensity = clamp(fresnel * (0.85 + uBass * 0.95) + ridge * (0.28 + uMid * 0.45), 0.0, 1.0);
  vec3 color = mix(coreColor, rimColor, rimIntensity);

  // Specular highlight tinted with accent
  vec3 lightDir = normalize(vec3(1.2, 1.8, 2.2));
  vec3 halfVector = normalize(lightDir + viewDir);
  float NdotH = max(dot(norm, halfVector), 0.0);
  float spec = pow(NdotH, 30.0) * (0.45 + uMid * 0.75);
  color += mix(vec3(1.0), uAccent, 0.4) * spec;

  gl_FragColor = vec4(color, 1.0);
}
`;

const IDLE_AUDIO_BANDS = Object.freeze({ bass: 0.08, mid: 0.06, high: 0.05 });
const FALLBACK_BG_HEX = '#06060a';

function parseThreeColorSafe(cssColor: string, fallbackHex: number): THREE.Color {
  try {
    if (cssColor) return new THREE.Color(cssColor);
  } catch {}
  return new THREE.Color(fallbackHex);
}

export const WebGLVisualizer: React.FC<WebGLVisualizerProps> = ({
  fullscreen = false,
  mini = false,
  paused = false,
  className = '',
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const isPlaying = useMonolithStore((s) => s.isPlaying);

  const isPlayingRef = useRef(isPlaying);
  const pausedRef = useRef(paused);

  const loopControlRef = useRef<{ sync: () => void } | null>(null);
  const colorSyncRef = useRef<((accent: string, secondary: string, bgBase: string) => void) | null>(null);

  const themeColorsRef = useRef<{ accent: string; secondary: string; bgBase: string }>({
    accent: '#ffffff',
    secondary: '#a1a1aa',
    bgBase: FALLBACK_BG_HEX,
  });

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    pausedRef.current = paused;
    loopControlRef.current?.sync();
  }, [paused, isPlaying]);

  useEffect(() => {
    const readCssHex = () => {
      const st = getComputedStyle(document.documentElement);
      const accent =
        st.getPropertyValue('--accent').trim() ||
        st.getPropertyValue('--theme-accent').trim() ||
        '#ffffff';
      const secondary = st.getPropertyValue('--accent-secondary').trim() || '#a1a1aa';
      const bgBase = st.getPropertyValue('--bg-base').trim() || FALLBACK_BG_HEX;
      themeColorsRef.current = { accent, secondary, bgBase };
      colorSyncRef.current?.(accent, secondary, bgBase);
    };
    const handleThemeEvent = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          accent?: string;
          accentSecondary?: string;
          bgBase?: string;
        }>
      ).detail;
      if (detail?.accent) {
        const accent = detail.accent;
        const secondary = detail.accentSecondary || themeColorsRef.current.secondary;
        const bgBase = detail.bgBase || themeColorsRef.current.bgBase;
        themeColorsRef.current = { accent, secondary, bgBase };
        colorSyncRef.current?.(accent, secondary, bgBase);
        return;
      }
      readCssHex();
    };
    readCssHex();
    window.addEventListener('monolith-theme-applied', handleThemeEvent);
    return () => window.removeEventListener('monolith-theme-applied', handleThemeEvent);
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 300;
    const height = container.clientHeight || 200;
    const desktopTauri = isTauri();
    const checkIsMobileViewport = (viewW: number) =>
      !desktopTauri && (viewW < 768 || (typeof window !== 'undefined' && window.innerWidth < 768));
    const isMobileViewport = checkIsMobileViewport(width);
    const sphereRadius = mini ? 1.2 : 1.55;
    const baseCameraZ = mini ? 5.2 : fullscreen ? 4.4 : 4.8;

    // Dynamic Resolution Scaling state (fullscreen only: downshifts once if sustained FPS drops)
    let drsApplied = false;
    let drsWarmupFrames = 0;
    let drsFrameCount = 0;
    let drsFrameSumMs = 0;
    let drsSlowWindows = 0;

    const computePixelRatio = (viewW: number) => {
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      if (checkIsMobileViewport(viewW)) {
        return Math.min(dpr, drsApplied ? 1.0 : 1.5);
      }
      if (!fullscreen) return 1;
      if (drsApplied) return 0.75;
      const isWideViewport =
        viewW >= 1600 || (typeof window !== 'undefined' && window.innerWidth >= 1600);
      return Math.min(dpr, isWideViewport ? 0.9 : 1.0);
    };

    const computeCameraZ = (aspect: number, fovDeg: number) => {
      if (!Number.isFinite(aspect) || aspect <= 0 || aspect >= 1) {
        return baseCameraZ;
      }
      const halfFovTan = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
      // Keep the entire outer halo (1.42 * sphereRadius) framed with side margin on narrow portrait screens
      const targetHalfWidth = sphereRadius * (fullscreen ? 1.62 : 1.56);
      const fitHorizontalZ = targetHalfWidth / (halfFovTan * Math.max(0.38, aspect));
      const scaledZ = baseCameraZ / Math.max(0.45, Math.pow(aspect, 0.78));
      return Math.max(baseCameraZ, Math.min(16, Math.max(fitHorizontalZ, scaledZ)));
    };

    // 1. Scene, Camera, Renderer (opaque swap-chain in fullscreen eliminates DWM alpha-compositing cost)
    const scene = new THREE.Scene();
    const initialAspect = width / height;
    const camera = new THREE.PerspectiveCamera(45, initialAspect, 0.1, 100);
    camera.position.z = computeCameraZ(initialAspect, camera.fov);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: !fullscreen,
        antialias: false,
        powerPreference: 'high-performance',
        stencil: false,
        depth: true,
      });
    } catch (err) {
      console.warn('[WebGLVisualizer] WebGL initialization failed, using fallback:', err);
      return;
    }
    renderer.setPixelRatio(computePixelRatio(width));
    renderer.setSize(width, height);
    if (fullscreen) {
      renderer.setClearColor(parseThreeColorSafe(themeColorsRef.current.bgBase, 0x06060a), 1);
    } else {
      renderer.setClearColor(0x000000, 0);
    }

    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.dataset.cameraZ = camera.position.z.toFixed(2);
    canvas.dataset.aspect = initialAspect.toFixed(3);
    container.appendChild(canvas);

    // 2. Central Sphere Geometry & ShaderMaterial (lean polycount tuned for smooth mobile & 144Hz WebView2 iGPU)
    const detailLevel = mini ? 12 : isMobileViewport ? 12 : 14;
    const geometry = new THREE.IcosahedronGeometry(sphereRadius, detailLevel);

    const initialAccent = parseThreeColorSafe(themeColorsRef.current.accent, 0xffffff);
    const initialSecondary = parseThreeColorSafe(themeColorsRef.current.secondary, 0xa1a1aa);

    const uniforms = {
      uTime: { value: 0 },
      uBass: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uAccent: { value: initialAccent.clone() },
      uAccentSecondary: { value: initialSecondary.clone() },
    };

    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms,
      transparent: false,
      wireframe: false,
    });

    const sphereMesh = new THREE.Mesh(geometry, material);
    scene.add(sphereMesh);

    // 3. Vivid Outer Additive Wireframe Cage + Halo Grid (Dynamic 0.35 - 0.85 opacity)
    const wireframeGeo = new THREE.IcosahedronGeometry(
      sphereRadius * 1.18,
      mini ? 5 : fullscreen ? 7 : 6
    );
    const wireframeMat = new THREE.MeshBasicMaterial({
      color: initialAccent.clone(),
      wireframe: true,
      transparent: true,
      opacity: 0.38,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wireframeMesh = new THREE.Mesh(wireframeGeo, wireframeMat);
    scene.add(wireframeMesh);

    const outerHaloGeo = new THREE.IcosahedronGeometry(
      sphereRadius * 1.42,
      mini ? 4 : fullscreen ? 5 : 4
    );
    const outerHaloMat = new THREE.MeshBasicMaterial({
      color: initialSecondary.clone(),
      wireframe: true,
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outerHaloMesh = new THREE.Mesh(outerHaloGeo, outerHaloMat);
    scene.add(outerHaloMesh);

    // 4. Animation Loop state flags declared early so colorSync/resize can paint a resting frame
    let animId = 0;
    let isDisposed = false;
    let isVisible = true;
    let isContextLost = false;
    let elapsed = 0;
    let lastFrameTime = performance.now();

    let bassLerp = 0.08;
    let midLerp = 0.06;
    let highLerp = 0.05;

    const canPaintStatic = () =>
      !isDisposed && !isContextLost && !document.hidden && !pausedRef.current && isVisible;

    colorSyncRef.current = (accentHex: string, secondaryHex: string, bgBaseHex: string) => {
      uniforms.uAccent.value.copy(parseThreeColorSafe(accentHex, 0xffffff));
      uniforms.uAccentSecondary.value.copy(parseThreeColorSafe(secondaryHex, 0xa1a1aa));
      wireframeMat.color.copy(uniforms.uAccent.value);
      outerHaloMat.color.copy(uniforms.uAccentSecondary.value);
      if (fullscreen) {
        renderer.setClearColor(parseThreeColorSafe(bgBaseHex, 0x06060a), 1);
      }
      if (!animId && canPaintStatic()) {
        renderer.render(scene, camera);
      }
    };

    // Responsive Resize
    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w === 0 || h === 0) return;
      const nextAspect = w / h;
      renderer.setPixelRatio(computePixelRatio(w));
      camera.aspect = nextAspect;
      camera.position.z = computeCameraZ(nextAspect, camera.fov);
      camera.updateProjectionMatrix();
      canvas.dataset.cameraZ = camera.position.z.toFixed(2);
      canvas.dataset.aspect = nextAspect.toFixed(3);
      renderer.setSize(w, h);
      if (!animId && canPaintStatic()) {
        renderer.render(scene, camera);
      }
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    // 5. Audio-Reactive Animation Loop (dt-normalized for 60/144Hz; halts completely when hidden, paused, stopped, or offscreen)

    const stopLoop = () => {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = 0;
      }
    };

    const drawScene = (now: number) => {
      const rawDeltaMs = now - lastFrameTime;
      if (rawDeltaMs < 0) {
        lastFrameTime = now;
      }
      const dt = Math.min(0.05, Math.max(0, rawDeltaMs * 0.001));
      lastFrameTime = now;
      elapsed += dt;

      // Fullscreen Dynamic Resolution Scaling: check rolling 30-frame average frameDelta
      if (fullscreen && !drsApplied && rawDeltaMs > 0 && rawDeltaMs < 100) {
        if (drsWarmupFrames < 10) {
          drsWarmupFrames++;
        } else {
          drsFrameSumMs += rawDeltaMs;
          drsFrameCount++;
          if (drsFrameCount >= 30) {
            const avgMs = drsFrameSumMs / drsFrameCount;
            drsFrameCount = 0;
            drsFrameSumMs = 0;
            if (avgMs > 20) {
              drsSlowWindows++;
              if (drsSlowWindows >= 2) {
                drsApplied = true;
                const w = container.clientWidth || width;
                const h = container.clientHeight || height;
                renderer.setPixelRatio(computePixelRatio(w));
                if (w > 0 && h > 0) {
                  renderer.setSize(w, h, false);
                }
              }
            } else {
              drsSlowWindows = 0;
            }
          }
        }
      }
      const currentlyPlaying = isPlayingRef.current;
      const bands = currentlyPlaying ? audioEngine.getFrequencyBands() : IDLE_AUDIO_BANDS;

      // Frame-rate-independent exponential smoothing (consistent response at 60Hz and 144Hz)
      const bassAlpha = 1 - Math.exp(-12 * dt);
      const midAlpha = 1 - Math.exp(-9 * dt);
      const highAlpha = 1 - Math.exp(-12 * dt);
      bassLerp += (bands.bass - bassLerp) * bassAlpha;
      midLerp += (bands.mid - midLerp) * midAlpha;
      highLerp += (bands.high - highLerp) * highAlpha;

      uniforms.uTime.value = elapsed;
      uniforms.uBass.value = bassLerp;
      uniforms.uMid.value = midLerp;
      uniforms.uHigh.value = highLerp;

      // Frame-rate-independent rotation normalized to 60 FPS baseline (dt * 60)
      const frameScale = dt * 60;
      sphereMesh.rotation.y += (0.0055 + bassLerp * 0.018) * frameScale;
      sphereMesh.rotation.x += (0.0032 + midLerp * 0.009) * frameScale;

      wireframeMesh.rotation.y -= (0.0045 + bassLerp * 0.015) * frameScale;
      wireframeMesh.rotation.z += (0.0025 + midLerp * 0.006) * frameScale;

      outerHaloMesh.rotation.y += (0.0028 + highLerp * 0.01) * frameScale;
      outerHaloMesh.rotation.x -= (0.002 + bassLerp * 0.007) * frameScale;

      // Always legible dynamic 0.35 - 0.85 opacity & punchy bass breathing scale
      wireframeMat.opacity = Math.max(
        0.35,
        Math.min(0.85, 0.35 + bassLerp * 0.65 + midLerp * 0.18)
      );
      wireframeMesh.scale.setScalar(1.0 + bassLerp * 0.24);

      outerHaloMat.opacity = Math.max(
        0.18,
        Math.min(0.55, 0.18 + highLerp * 0.42 + bassLerp * 0.18)
      );
      outerHaloMesh.scale.setScalar(1.0 + midLerp * 0.16 + bassLerp * 0.12);

      renderer.render(scene, camera);
    };

    const shouldRunLoop = () =>
      !isDisposed &&
      !isContextLost &&
      !document.hidden &&
      !pausedRef.current &&
      isVisible &&
      isPlayingRef.current;

    const render = (rafNow: number) => {
      animId = 0;
      if (!shouldRunLoop()) return;
      drawScene(rafNow);
      animId = requestAnimationFrame(render);
    };

    const syncLoop = () => {
      if (shouldRunLoop()) {
        const now = performance.now();
        lastFrameTime = now;
        drawScene(now);
        if (!animId) {
          animId = requestAnimationFrame(render);
        }
      } else {
        stopLoop();
        // Paint one crisp resting frame when paused/visible, then stay at 0 rAF
        if (canPaintStatic()) {
          bassLerp = IDLE_AUDIO_BANDS.bass;
          midLerp = IDLE_AUDIO_BANDS.mid;
          highLerp = IDLE_AUDIO_BANDS.high;
          const now = performance.now();
          lastFrameTime = now;
          drawScene(now);
        }
      }
    };

    loopControlRef.current = { sync: syncLoop };

    const handleVisibilityChange = () => syncLoop();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      isContextLost = true;
      stopLoop();
    };
    const handleContextRestored = () => {
      isContextLost = false;
      handleResize();
      syncLoop();
    };
    canvas.addEventListener('webglcontextlost', handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', handleContextRestored, false);

    const intersectionObserver =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              const nextVisible = entries.some((entry) => entry.isIntersecting);
              if (nextVisible !== isVisible) {
                isVisible = nextVisible;
                syncLoop();
              }
            },
            { threshold: 0.01 }
          )
        : null;
    intersectionObserver?.observe(container);

    syncLoop();

    // 6. Strict WebGL Context & Resource Disposal
    return () => {
      isDisposed = true;
      loopControlRef.current = null;
      colorSyncRef.current = null;
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      canvas.removeEventListener('webglcontextlost', handleContextLost, false);
      canvas.removeEventListener('webglcontextrestored', handleContextRestored, false);
      intersectionObserver?.disconnect();
      resizeObserver.disconnect();

      geometry.dispose();
      material.dispose();
      wireframeGeo.dispose();
      wireframeMat.dispose();
      outerHaloGeo.dispose();
      outerHaloMat.dispose();

      renderer.dispose();
      renderer.forceContextLoss();

      if (container.contains(canvas)) {
        container.removeChild(canvas);
      }
    };
  }, [fullscreen, mini]);

  return (
    <div
      ref={mountRef}
      className={`w-full h-full relative overflow-hidden pointer-events-none select-none ${className}`}
      style={{ contain: 'strict' }}
    />
  );
};

export default WebGLVisualizer;
