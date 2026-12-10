import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export interface View {
  /** Camera offset from the target. */
  offset: THREE.Vector3;
  /** Returns the point to look at (may follow a moving body part). */
  target: (out: THREE.Vector3) => THREE.Vector3;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(32, 1, 0.05, 60);
  readonly orbit: OrbitControls;
  private key: THREE.DirectionalLight;
  private view: View | null = null;
  private follow = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene.background = new THREE.Color(0x14161b);
    this.scene.fog = new THREE.Fog(0x14161b, 7, 16);

    this.scene.add(new THREE.HemisphereLight(0xdfe7ff, 0x3a2f28, 0.85));
    this.key = new THREE.DirectionalLight(0xfff1dc, 2.4);
    this.key.position.set(2.2, 4.2, 3.4);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    const sc = this.key.shadow.camera;
    sc.left = -2.4;
    sc.right = 2.4;
    sc.top = 2.6;
    sc.bottom = -1;
    sc.near = 0.5;
    sc.far = 12;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.022;
    this.scene.add(this.key);
    const rim = new THREE.DirectionalLight(0x9fb8ff, 1.1);
    rim.position.set(-3, 2.5, -3);
    this.scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(-2, 1.5, 4);
    this.scene.add(fill);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(9, 64),
      new THREE.MeshStandardMaterial({ color: 0x5a4a3c, roughness: 0.82, metalness: 0 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    const riser = new THREE.Mesh(
      new THREE.CylinderGeometry(1.9, 1.95, 0.02, 64),
      new THREE.MeshStandardMaterial({ color: 0x6b5847, roughness: 0.7 }),
    );
    riser.position.y = -0.009;
    riser.receiveShadow = true;
    this.scene.add(riser);

    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.minDistance = 0.25;
    this.orbit.maxDistance = 9;
    this.orbit.maxPolarAngle = Math.PI * 0.52;
    this.camera.position.set(0, 1.35, 4.2);
    this.orbit.target.set(0, 0.95, 0);
  }

  setQuality(q: { pixelRatio: number; shadows: boolean }) {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.key.castShadow = q.shadows;
    this.resize();
  }

  /** Move the camera to a preset; following views keep tracking their target afterwards. */
  setView(view: View) {
    this.view = view;
    view.target(this.follow);
    this.orbit.target.copy(this.follow);
    this.camera.position.copy(this.follow).add(view.offset);
    this.orbit.update();
  }

  resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render() {
    if (this.view) {
      // carry the orbit pivot (and the camera with it) along with a moving target
      this.view.target(this.tmp);
      this.tmp.sub(this.follow).multiplyScalar(0.12);
      this.follow.add(this.tmp);
      this.orbit.target.add(this.tmp);
      this.camera.position.add(this.tmp);
    }
    this.orbit.update();
    this.renderer.render(this.scene, this.camera);
  }
}
