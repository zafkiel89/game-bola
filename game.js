// ============================================================
//  ROLLING GIANT — 3D Rolling Ball Game
//  Three.js + Cannon-es (loaded globally via CDN)
//  Features: Katamari-style absorption, orbit camera, physics
// ============================================================
(function () {
    'use strict';

    // ── DOM refs ────────────────────────────────────────────
    const canvas = document.getElementById('gameCanvas');
    const sizeEl = document.getElementById('sizeValue');
    const distEl = document.getElementById('distanceValue');
    const crushedEl = document.getElementById('crushedValue');
    const hudVoice = document.getElementById('hudVoice');
    const voiceValEl = document.getElementById('voiceCommandValue');
    const controlsHint = document.getElementById('controlsHint');
    const titleScreen = document.getElementById('titleScreen');
    const startBtnKeyboard = document.getElementById('startBtnKeyboard');
    const startBtnVoice = document.getElementById('startBtnVoice');

    // ── Constants ───────────────────────────────────────────
    const INITIAL_RADIUS = 1;
    const BASE_FORCE = 75;
    const GROWTH_RATE = 0.001;
    const ABSORB_GROWTH = 0.5;        // big radius gain per absorbed obstacle
    const MAX_RADIUS = 80;
    const CAM_BASE_DIST = 8;
    const CAM_BASE_HEIGHT = 4;
    const CAM_ZOOM_K = 2.8;
    const CAM_HEIGHT_K = 1.2;
    const CAM_SMOOTH = 0.08;
    const CHUNK_SIZE = 100;
    const ABSORB_MASS_RATIO = 1.2;    // easier to absorb (lower ratio)
    const FOG_COLOR = 0x0b0b1a;

    // ── State ───────────────────────────────────────────────
    let gameStarted = false;
    let ballRadius = INITIAL_RADIUS;
    let targetBallRadius = INITIAL_RADIUS;
    let totalDistance = 0;
    let absorbedCount = 0;
    let lastBallPos = new THREE.Vector3();
    const keys = {};
    const loadedChunks = new Set();
    const obstacles = [];
    const movingPlatforms = [];
    const absorbedMeshes = [];         // meshes attached to ball

    // Camera orbit state
    let camTheta = Math.PI;            // horizontal angle (behind ball)
    let camPhi = 0.45;                 // vertical angle (radians from horizontal)
    let isRightDragging = false;
    let lastMouseX = 0, lastMouseY = 0;

    // Control State
    let controlMode = 'keyboard'; // 'keyboard' or 'voice'
    let activeVoiceCommand = null;
    let voiceRecognition = null;

    // ── Three.js Setup ──────────────────────────────────────
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(FOG_COLOR);
    scene.fog = new THREE.FogExp2(FOG_COLOR, 0.006);

    const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.5, 2000);
    camera.position.set(0, CAM_BASE_HEIGHT, CAM_BASE_DIST);

    // ── Lighting ────────────────────────────────────────────
    scene.add(new THREE.HemisphereLight(0x6366f1, 0x1e1b4b, 0.7));

    const dirLight = new THREE.DirectionalLight(0xf8fafc, 1.3);
    dirLight.position.set(30, 60, 20);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.near = 1;
    dirLight.shadow.camera.far = 300;
    dirLight.shadow.camera.left = -100;
    dirLight.shadow.camera.right = 100;
    dirLight.shadow.camera.top = 100;
    dirLight.shadow.camera.bottom = -100;
    dirLight.shadow.bias = -0.001;
    scene.add(dirLight);

    scene.add(new THREE.PointLight(0xa78bfa, 0.5, 120));
    scene.add(new THREE.PointLight(0x34d399, 0.3, 120));

    // ── Skybox ──────────────────────────────────────────────
    const skyGeo = new THREE.SphereGeometry(600, 32, 32);
    const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
            topColor: { value: new THREE.Color(0x1a1a2e) },
            bottomColor: { value: new THREE.Color(0x0a0a0f) },
            midColor: { value: new THREE.Color(0x16213e) },
        },
        vertexShader: [
            'varying vec3 vWorldPos;',
            'void main(){',
            '  vWorldPos=(modelMatrix*vec4(position,1.0)).xyz;',
            '  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);',
            '}'
        ].join('\n'),
        fragmentShader: [
            'uniform vec3 topColor,bottomColor,midColor;',
            'varying vec3 vWorldPos;',
            'void main(){',
            '  float h=normalize(vWorldPos+20.0).y;',
            '  float t=max(pow(max(h,0.0),0.4),0.0);',
            '  vec3 c=mix(bottomColor,midColor,clamp(t*2.0,0.0,1.0));',
            '  c=mix(c,topColor,clamp((t-0.5)*2.0,0.0,1.0));',
            '  gl_FragColor=vec4(c,1.0);',
            '}'
        ].join('\n'),
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));

    // ── Cannon-es Physics ───────────────────────────────────
    const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -22, 0) });
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.allowSleep = true;
    world.solver.iterations = 10;

    const groundPhysMat = new CANNON.Material('ground');
    const ballPhysMat = new CANNON.Material('ball');
    const obstaclePhysMat = new CANNON.Material('obstacle');

    world.addContactMaterial(new CANNON.ContactMaterial(ballPhysMat, groundPhysMat, { friction: 0.6, restitution: 0.15 }));
    world.addContactMaterial(new CANNON.ContactMaterial(ballPhysMat, obstaclePhysMat, { friction: 0.4, restitution: 0.25 }));
    world.addContactMaterial(new CANNON.ContactMaterial(obstaclePhysMat, groundPhysMat, { friction: 0.5, restitution: 0.1 }));

    // ── Ground ──────────────────────────────────────────────
    function createGround() {
        const body = new CANNON.Body({ mass: 0, shape: new CANNON.Plane(), material: groundPhysMat });
        body.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
        world.addBody(body);

        const size = 1000;
        const geo = new THREE.PlaneGeometry(size, size, 100, 100);

        // Procedural grid texture
        const c = document.createElement('canvas');
        c.width = 512; c.height = 512;
        const ctx = c.getContext('2d');

        // Base gradient
        const grd = ctx.createRadialGradient(256, 256, 0, 256, 256, 360);
        grd.addColorStop(0, '#14142b');
        grd.addColorStop(1, '#0d0d1f');
        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, 512, 512);

        // Fine grid
        ctx.strokeStyle = 'rgba(100, 100, 240, 0.08)';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 512; i += 16) {
            ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke();
        }
        // Major grid
        ctx.strokeStyle = 'rgba(130, 130, 255, 0.12)';
        ctx.lineWidth = 2;
        for (let i = 0; i <= 512; i += 64) {
            ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke();
        }
        // Glow dots at intersections
        ctx.fillStyle = 'rgba(167, 139, 250, 0.15)';
        for (let x = 0; x <= 512; x += 64) {
            for (let y = 0; y <= 512; y += 64) {
                ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill();
            }
        }

        const tex = new THREE.CanvasTexture(c);
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(size / 8, size / 8);

        const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.15 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.receiveShadow = true;
        scene.add(mesh);
    }

    // ── Ball ────────────────────────────────────────────────
    let ballBody, ballMesh, ballGroup;

    function createBall() {
        const shape = new CANNON.Sphere(INITIAL_RADIUS);
        ballBody = new CANNON.Body({
            mass: 5, shape, material: ballPhysMat,
            linearDamping: 0.22, angularDamping: 0.3,
        });
        ballBody.position.set(0, INITIAL_RADIUS + 0.5, 0);
        world.addBody(ballBody);

        // Ball mesh group (ball + absorbed objects will be children)
        ballGroup = new THREE.Group();
        scene.add(ballGroup);

        const geo = new THREE.SphereGeometry(1, 48, 48);
        const mat = new THREE.MeshStandardMaterial({
            color: 0x8b5cf6,
            roughness: 0.15,
            metalness: 0.85,
        });
        ballMesh = new THREE.Mesh(geo, mat);
        ballMesh.castShadow = true;
        ballMesh.receiveShadow = true;
        ballGroup.add(ballMesh);

        // Glow ring
        const glowGeo = new THREE.RingGeometry(1.02, 1.18, 48);
        const glowMat = new THREE.MeshBasicMaterial({
            color: 0xc084fc, transparent: true, opacity: 0.12, side: THREE.DoubleSide,
        });
        const ring = new THREE.Mesh(glowGeo, glowMat);
        ring.rotation.x = -Math.PI / 2;
        ballMesh.add(ring);

        lastBallPos.set(0, INITIAL_RADIUS, 0);
    }

    // ── Obstacle Colors ─────────────────────────────────────
    const TIER_COLORS = {
        1: [0xfbbf24, 0xf59e0b, 0xd97706, 0xf97316, 0xfb923c, 0xfdba74],
        2: [0x60a5fa, 0x3b82f6, 0x818cf8, 0x6366f1, 0xa78bfa, 0x7c3aed],
        3: [0x10b981, 0x059669, 0x0d9488, 0x14b8a6, 0x2dd4bf, 0x06b6d4],
    };
    function pickColor(tier) {
        const c = TIER_COLORS[tier];
        return c[Math.floor(Math.random() * c.length)];
    }

    // ── Spawn Functions ─────────────────────────────────────
    function spawnObstacle(x, z, tier) {
        const types = ['box', 'cylinder', 'tallBox', 'box', 'sphere'];
        const type = types[Math.floor(Math.random() * types.length)];

        let s, mass;
        switch (tier) {
            case 1: s = 0.3 + Math.random() * 0.7; mass = 1.5 + Math.random() * 3; break;
            case 2: s = 1.0 + Math.random() * 1.8; mass = 12 + Math.random() * 25; break;
            default: s = 2.5 + Math.random() * 4.5; mass = 60 + Math.random() * 140; break;
        }

        const color = pickColor(tier);
        let geo, phShape, bodyH;

        switch (type) {
            case 'box': {
                const w = s * (0.7 + Math.random() * 0.6);
                const h = s * (0.5 + Math.random() * 0.7);
                const d = s * (0.7 + Math.random() * 0.6);
                geo = new THREE.BoxGeometry(w, h, d);
                phShape = new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2));
                bodyH = h / 2;
                break;
            }
            case 'tallBox': {
                const w = s * 0.5, h = s * (1.5 + Math.random() * 1.2), d = s * 0.5;
                geo = new THREE.BoxGeometry(w, h, d);
                phShape = new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2));
                bodyH = h / 2;
                break;
            }
            case 'cylinder': {
                const r = s * (0.25 + Math.random() * 0.35);
                const h = s * (0.6 + Math.random() * 1.0);
                geo = new THREE.CylinderGeometry(r, r, h, 16);
                phShape = new CANNON.Cylinder(r, r, h, 12);
                bodyH = h / 2;
                break;
            }
            case 'sphere': {
                const r = s * (0.3 + Math.random() * 0.4);
                geo = new THREE.SphereGeometry(r, 16, 16);
                phShape = new CANNON.Sphere(r);
                bodyH = r;
                break;
            }
        }

        const mat = new THREE.MeshStandardMaterial({
            color, roughness: 0.4, metalness: 0.35,
        });

        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.position.set(x, bodyH, z);
        scene.add(mesh);

        const body = new CANNON.Body({
            mass: 0, shape: phShape, material: obstaclePhysMat,
            position: new CANNON.Vec3(x, bodyH, z),
        });
        body.allowSleep = true;
        world.addBody(body);

        obstacles.push({ mesh, body, tier, originalMass: mass, alive: true, type, size: s });
    }

    function spawnRamp(x, z, tier) {
        const s = tier === 1 ? 1.5 : tier === 2 ? 3 : 6;
        const w = s * 2.5, h = s * 0.6, d = s * 4;
        const color = pickColor(tier);

        const geo = new THREE.BoxGeometry(w, h, d);
        const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true; mesh.receiveShadow = true;
        mesh.position.set(x, h / 2, z);
        mesh.rotation.x = -0.2;
        scene.add(mesh);

        const phShape = new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2));
        const body = new CANNON.Body({
            mass: 0, shape: phShape, material: obstaclePhysMat,
            position: new CANNON.Vec3(x, h / 2, z),
        });
        body.quaternion.setFromEuler(-0.2, 0, 0);
        world.addBody(body);
        obstacles.push({ mesh, body, tier, originalMass: 99999, alive: true, type: 'ramp', size: s });
    }

    function spawnMovingPlatform(x, z, tier) {
        const s = tier === 1 ? 1.5 : tier === 2 ? 3 : 5;
        const w = s * 2, h = 0.5, d = s * 2;
        const color = pickColor(tier);

        const geo = new THREE.BoxGeometry(w, h, d);
        const mat = new THREE.MeshStandardMaterial({
            color, roughness: 0.3, metalness: 0.5,
            emissive: color, emissiveIntensity: 0.08,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.position.set(x, h / 2 + 0.5, z);
        scene.add(mesh);

        const phShape = new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2));
        const body = new CANNON.Body({
            mass: 0, shape: phShape, material: groundPhysMat,
            position: new CANNON.Vec3(x, h / 2 + 0.5, z),
            type: CANNON.Body.KINEMATIC,
        });
        world.addBody(body);

        movingPlatforms.push({
            mesh, body, origin: { x, z },
            axis: Math.random() > 0.5 ? 'x' : 'z',
            amplitude: 6 + Math.random() * 12,
            speed: 0.4 + Math.random() * 1.2,
        });
    }

    function spawnWall(x, z, tier) {
        const s = tier === 1 ? 1 : tier === 2 ? 2.5 : 5;
        const w = s * 5, h = s * 1.5, d = s * 0.6;
        const color = pickColor(tier);

        const angle = Math.random() * Math.PI;
        const geo = new THREE.BoxGeometry(w, h, d);
        const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.3 });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(x, h / 2, z);
        mesh.rotation.y = angle;
        mesh.castShadow = true; mesh.receiveShadow = true;
        scene.add(mesh);

        const phShape = new CANNON.Box(new CANNON.Vec3(w / 2, h / 2, d / 2));
        const body = new CANNON.Body({ mass: 0, shape: phShape, material: obstaclePhysMat, position: new CANNON.Vec3(x, h / 2, z) });
        body.quaternion.setFromEuler(0, angle, 0);
        world.addBody(body);
        obstacles.push({ mesh, body, tier, originalMass: tier * 40 + 20, alive: true, type: 'wall', size: s });
    }

    function spawnCluster(cx, cz, tier) {
        // Cluster of small objects grouped together
        const count = 4 + Math.floor(Math.random() * 6);
        const spread = tier === 1 ? 3 : tier === 2 ? 6 : 10;
        for (let i = 0; i < count; i++) {
            const ox = cx + (Math.random() - 0.5) * spread;
            const oz = cz + (Math.random() - 0.5) * spread;
            spawnObstacle(ox, oz, tier);
        }
    }

    // ── Chunk Generation (improved map) ─────────────────────
    function generateChunk(cx, cz) {
        const key = cx + ',' + cz;
        if (loadedChunks.has(key)) return;
        loadedChunks.add(key);

        const baseX = cx * CHUNK_SIZE;
        const baseZ = cz * CHUNK_SIZE;
        const dist = Math.sqrt(cx * cx + cz * cz);

        // Clear spawn area — only very few small obstacles
        if (dist < 0.5) {
            for (let i = 0; i < 12; i++) {
                const ox = baseX + (Math.random() - 0.5) * CHUNK_SIZE * 0.8;
                const oz = baseZ + (Math.random() - 0.5) * CHUNK_SIZE * 0.8;
                if (Math.abs(ox) < 8 && Math.abs(oz) < 8) continue;
                spawnObstacle(ox, oz, 1);
            }
            // A few decorative clusters
            if (Math.random() > 0.3) spawnCluster(baseX + 25, baseZ + 20, 1);
            if (Math.random() > 0.3) spawnCluster(baseX - 30, baseZ - 25, 1);
            return;
        }

        // Tier mix based on distance
        let t1, t2, t3;
        if (dist < 2) {
            t1 = 15 + Math.floor(Math.random() * 6);
            t2 = 3 + Math.floor(Math.random() * 3);
            t3 = 0;
        } else if (dist < 4) {
            t1 = 10 + Math.floor(Math.random() * 4);
            t2 = 7 + Math.floor(Math.random() * 5);
            t3 = 2 + Math.floor(Math.random() * 2);
        } else {
            t1 = 6 + Math.floor(Math.random() * 3);
            t2 = 6 + Math.floor(Math.random() * 5);
            t3 = 4 + Math.floor(Math.random() * 5);
        }

        // Spawn individual obstacles
        for (let i = 0; i < t1; i++) spawnObstacle(baseX + (Math.random() - 0.5) * CHUNK_SIZE * 0.9, baseZ + (Math.random() - 0.5) * CHUNK_SIZE * 0.9, 1);
        for (let i = 0; i < t2; i++) spawnObstacle(baseX + (Math.random() - 0.5) * CHUNK_SIZE * 0.9, baseZ + (Math.random() - 0.5) * CHUNK_SIZE * 0.9, 2);
        for (let i = 0; i < t3; i++) spawnObstacle(baseX + (Math.random() - 0.5) * CHUNK_SIZE * 0.9, baseZ + (Math.random() - 0.5) * CHUNK_SIZE * 0.9, 3);

        // Clusters — groups of objects
        if (Math.random() > 0.3) {
            const ct = dist < 2 ? 1 : dist < 4 ? 2 : 3;
            spawnCluster(baseX + (Math.random() - 0.5) * 50, baseZ + (Math.random() - 0.5) * 50, ct);
        }

        // Walls
        if (Math.random() > 0.4) {
            const wt = dist < 2 ? 1 : dist < 4 ? 2 : 3;
            spawnWall(baseX + (Math.random() - 0.5) * 60, baseZ + (Math.random() - 0.5) * 60, wt);
        }

        // Ramps
        if (Math.random() > 0.5) {
            const rt = dist < 2 ? 1 : dist < 4 ? 2 : 3;
            spawnRamp(baseX + (Math.random() - 0.5) * 50, baseZ + (Math.random() - 0.5) * 50, rt);
        }

        // Moving platforms
        if (Math.random() > 0.55) {
            const pt = dist < 2 ? 1 : dist < 4 ? 2 : 3;
            spawnMovingPlatform(baseX + (Math.random() - 0.5) * 50, baseZ + (Math.random() - 0.5) * 50, pt);
        }

        // Extra wall for variety at medium+ distance
        if (dist >= 2 && Math.random() > 0.5) {
            spawnWall(baseX + (Math.random() - 0.5) * 60, baseZ + (Math.random() - 0.5) * 60, dist < 4 ? 2 : 3);
        }
    }

    function updateChunks() {
        var bx = Math.round(ballBody.position.x / CHUNK_SIZE);
        var bz = Math.round(ballBody.position.z / CHUNK_SIZE);
        var viewRange = Math.max(2, Math.ceil(ballRadius / 12) + 2);
        for (var dx = -viewRange; dx <= viewRange; dx++)
            for (var dz = -viewRange; dz <= viewRange; dz++)
                generateChunk(bx + dx, bz + dz);
    }

    // ── Growth ──────────────────────────────────────────────
    let lastSizeMilestone = 1;

    function updateGrowth(dt) {
        var pos = ballBody.position;
        var curPos = new THREE.Vector3(pos.x, pos.y, pos.z);
        var d = curPos.distanceTo(lastBallPos);
        lastBallPos.copy(curPos);

        if (d > 0.01 && d < 10) {
            totalDistance += d;
            targetBallRadius = Math.min(INITIAL_RADIUS + totalDistance * GROWTH_RATE, MAX_RADIUS);
        }

        ballRadius = THREE.MathUtils.lerp(ballRadius, targetBallRadius, dt * 8);
        ballMesh.scale.setScalar(ballRadius);

        // Update physics shape
        var currentR = ballBody.shapes[0].radius;
        if (Math.abs(ballRadius - currentR) > 0.05) {
            ballBody.removeShape(ballBody.shapes[0]);
            ballBody.addShape(new CANNON.Sphere(ballRadius));
            ballBody.mass = 5 * Math.pow(ballRadius / INITIAL_RADIUS, 3);
            ballBody.updateMassProperties();
        }

        // Milestones
        var sizeFactor = ballRadius / INITIAL_RADIUS;
        var milestone = Math.floor(sizeFactor);
        if (milestone > lastSizeMilestone && milestone >= 2) {
            lastSizeMilestone = milestone;
            showSizePulse(milestone);
        }

        sizeEl.textContent = sizeFactor.toFixed(1) + 'x';
        distEl.textContent = Math.floor(totalDistance) + ' m';
    }

    function showSizePulse(size) {
        var el = document.createElement('div');
        el.className = 'size-pulse';
        el.textContent = size + 'x';
        document.body.appendChild(el);
        setTimeout(function () { el.remove(); }, 1000);
    }

    // ── Katamari Absorption ─────────────────────────────────
    function absorbObstacle(obs) {
        obs.alive = false;

        // Remove from physics world
        world.removeBody(obs.body);

        // Remove from scene (will re-parent to ball group)
        scene.remove(obs.mesh);

        // Calculate world position relative to ball center
        var bp = ballBody.position;
        var op = obs.body.position;
        var dx = op.x - bp.x;
        var dy = op.y - bp.y;
        var dz = op.z - bp.z;

        // Normalize direction and place on ball surface
        var dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 0.01) dist = 1;
        var nx = dx / dist, ny = dy / dist, nz = dz / dist;

        // Position on ball surface
        var surfR = ballRadius * 0.95;

        // Create a smaller copy for the absorbed piece
        var absScale = Math.min(obs.size * 0.6 / ballRadius, 0.4);
        var absMesh = obs.mesh.clone();
        absMesh.scale.setScalar(absScale);
        absMesh.position.set(nx * surfR, ny * surfR, nz * surfR);

        // Random slight rotation for organic look
        absMesh.rotation.set(
            Math.random() * Math.PI * 2,
            Math.random() * Math.PI * 2,
            Math.random() * Math.PI * 2
        );

        ballGroup.add(absMesh);
        absorbedMeshes.push(absMesh);

        // Grow ball significantly on absorption
        var volumeGain = obs.size * obs.size * ABSORB_GROWTH;
        targetBallRadius = Math.min(targetBallRadius + volumeGain * 0.12, MAX_RADIUS);

        absorbedCount++;
        crushedEl.textContent = absorbedCount;

        // Dispose original mesh geometry/material
        obs.mesh.geometry.dispose();
        obs.mesh.material.dispose();
    }

    function updateCollisions() {
        var ballMass = ballBody.mass;

        for (var i = obstacles.length - 1; i >= 0; i--) {
            var obs = obstacles[i];
            if (!obs.alive) { obstacles.splice(i, 1); continue; }

            var dx = ballBody.position.x - obs.body.position.x;
            var dy = ballBody.position.y - obs.body.position.y;
            var dz = ballBody.position.z - obs.body.position.z;
            var distSq = dx * dx + dy * dy + dz * dz;
            var touchDist = ballRadius + obs.size * 1.5;

            if (distSq > touchDist * touchDist) continue;

            // Can we absorb this obstacle?
            if (ballMass > obs.originalMass * ABSORB_MASS_RATIO && obs.type !== 'ramp') {
                absorbObstacle(obs);
                obstacles.splice(i, 1);
            }
        }
    }

    // ── Camera (orbit + follow) ─────────────────────────────
    // Right-click drag to orbit
    canvas.addEventListener('mousedown', function (e) {
        if (e.button === 2) {
            isRightDragging = true;
            lastMouseX = e.clientX;
            lastMouseY = e.clientY;
        }
    });
    window.addEventListener('mouseup', function (e) {
        if (e.button === 2) isRightDragging = false;
    });
    window.addEventListener('mousemove', function (e) {
        if (!isRightDragging) return;
        var dx = e.clientX - lastMouseX;
        var dy = e.clientY - lastMouseY;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        camTheta -= dx * 0.005;
        camPhi = Math.max(0.1, Math.min(1.2, camPhi + dy * 0.005));
    });
    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    function updateCamera() {
        var targetDist = CAM_BASE_DIST + CAM_ZOOM_K * ballRadius;
        var targetHeight = CAM_BASE_HEIGHT + CAM_HEIGHT_K * ballRadius;

        var bx = ballBody.position.x;
        var by = ballBody.position.y;
        var bz = ballBody.position.z;

        // Spherical coordinates: theta = horizontal, phi = vertical
        var offX = Math.sin(camTheta) * Math.cos(camPhi) * targetDist;
        var offY = Math.sin(camPhi) * targetDist + targetHeight * 0.5;
        var offZ = Math.cos(camTheta) * Math.cos(camPhi) * targetDist;

        var idealPos = new THREE.Vector3(bx + offX, by + offY, bz + offZ);
        camera.position.lerp(idealPos, CAM_SMOOTH);

        var lookTarget = new THREE.Vector3(bx, by + ballRadius * 0.3, bz);
        camera.lookAt(lookTarget);
    }

    // Auto-rotate camera behind ball movement (only when not dragging)
    function autoRotateCamera() {
        if (isRightDragging) return;
        var vel = ballBody.velocity;
        var speed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
        if (speed > 1.5) {
            var moveAngle = Math.atan2(-vel.x, -vel.z);
            // Smoothly rotate towards behind the ball
            var diff = moveAngle - camTheta;
            // Normalize to [-PI, PI]
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            camTheta += diff * 0.02;
        }
    }

    // ── Shadow Camera Follow ────────────────────────────────
    function updateShadowCamera() {
        dirLight.position.set(ballBody.position.x + 30, 60 + ballRadius * 2, ballBody.position.z + 20);
        dirLight.target.position.set(ballBody.position.x, ballBody.position.y, ballBody.position.z);
        dirLight.target.updateMatrixWorld();
        var s = Math.max(50, ballRadius * 6);
        dirLight.shadow.camera.left = -s;
        dirLight.shadow.camera.right = s;
        dirLight.shadow.camera.top = s;
        dirLight.shadow.camera.bottom = -s;
        dirLight.shadow.camera.updateProjectionMatrix();
    }

    // ── Input & Voice Control ───────────────────────────────
    window.addEventListener('keydown', function (e) { keys[e.key.toLowerCase()] = true; });
    window.addEventListener('keyup', function (e) { keys[e.key.toLowerCase()] = false; });

    function setupVoiceRecognition() {
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) {
            alert("Maaf, browser Anda tidak mendukung fitur perintah suara (Web Speech API). Harap gunakan Chrome.");
            controlMode = 'keyboard';
            return;
        }

        voiceRecognition = new SpeechRecognition();
        voiceRecognition.lang = 'id-ID';
        voiceRecognition.continuous = true;
        voiceRecognition.interimResults = true;

        voiceRecognition.onstart = function () {
            voiceValEl.textContent = "Mendengarkan...";
            voiceValEl.classList.remove('voice-active');
        };

        voiceRecognition.onresult = function (event) {
            let transcript = '';
            // Get the most recent result (working backwards to find the latest valid command)
            for (let i = event.resultIndex; i < event.results.length; i++) {
                transcript += event.results[i][0].transcript.toLowerCase() + ' ';
            }

            // Parse Indonesian commands
            if (transcript.includes('maju') || transcript.includes('depan') || transcript.includes('lurus')) {
                activeVoiceCommand = 'forward';
                updateVoiceHUD('MAJU');
            } else if (transcript.includes('mundur') || transcript.includes('belakang')) {
                activeVoiceCommand = 'backward';
                updateVoiceHUD('MUNDUR');
            } else if (transcript.includes('kiri')) {
                activeVoiceCommand = 'left';
                updateVoiceHUD('KIRI');
            } else if (transcript.includes('kanan')) {
                activeVoiceCommand = 'right';
                updateVoiceHUD('KANAN');
            } else if (transcript.includes('berhenti') || transcript.includes('stop') || transcript.includes('diam')) {
                activeVoiceCommand = null;
                updateVoiceHUD('BERHENTI');
                setTimeout(() => { if (!activeVoiceCommand) voiceValEl.textContent = "Mendengarkan..."; voiceValEl.classList.remove('voice-active'); }, 1000);
            }
        };

        voiceRecognition.onerror = function (event) {
            console.error("Speech recognition error", event.error);
            if (event.error === 'not-allowed') {
                alert("Akses mikrofon ditolak.");
                controlMode = 'keyboard';
            }
        };

        voiceRecognition.onend = function () {
            // Auto-restart to keep listening
            if (gameStarted && controlMode === 'voice') {
                try { voiceRecognition.start(); } catch (e) { }
            }
        };

        try {
            voiceRecognition.start();
        } catch (e) {
            console.error(e);
        }
    }

    function updateVoiceHUD(cmd) {
        voiceValEl.textContent = cmd;
        voiceValEl.classList.add('voice-active');
    }

    function applyMovement() {
        var force = BASE_FORCE * Math.pow(ballRadius / INITIAL_RADIUS, 2.5);
        var pushForce = force * 0.25;  // direct push for instant response

        // Use camera-relative directions
        var camFwd = new THREE.Vector3();
        camera.getWorldDirection(camFwd);
        camFwd.y = 0;
        camFwd.normalize();

        var camRight = new THREE.Vector3();
        camRight.crossVectors(camFwd, new THREE.Vector3(0, 1, 0)).normalize();

        var tX = 0, tZ = 0;

        if (controlMode === 'keyboard') {
            if (keys['w']) { tX += camFwd.x; tZ += camFwd.z; }
            if (keys['s']) { tX -= camFwd.x; tZ -= camFwd.z; }
            if (keys['a']) { tX -= camRight.x; tZ -= camRight.z; }
            if (keys['d']) { tX += camRight.x; tZ += camRight.z; }
        } else if (controlMode === 'voice') {
            if (activeVoiceCommand === 'forward') { tX += camFwd.x; tZ += camFwd.z; }
            if (activeVoiceCommand === 'backward') { tX -= camFwd.x; tZ -= camFwd.z; }
            if (activeVoiceCommand === 'left') { tX -= camRight.x; tZ -= camRight.z; }
            if (activeVoiceCommand === 'right') { tX += camRight.x; tZ += camRight.z; }
        }

        if (tX !== 0 || tZ !== 0) {
            // Torque for realistic rolling
            var torque = new CANNON.Vec3(tZ * force, 0, -tX * force);
            ballBody.torque.vadd(torque, ballBody.torque);
            // Direct force for instant responsiveness (no delay)
            var push = new CANNON.Vec3(tX * pushForce, 0, tZ * pushForce);
            ballBody.force.vadd(push, ballBody.force);
            ballBody.wakeUp();
        }
    }

    // ── Moving Platforms ────────────────────────────────────
    function updateMovingPlatforms(time) {
        for (var i = 0; i < movingPlatforms.length; i++) {
            var p = movingPlatforms[i];
            var off = Math.sin(time * p.speed) * p.amplitude;
            if (p.axis === 'x') {
                p.body.position.x = p.origin.x + off;
                p.mesh.position.x = p.body.position.x;
            } else {
                p.body.position.z = p.origin.z + off;
                p.mesh.position.z = p.body.position.z;
            }
        }
    }

    // ── Sync Physics → Visual ───────────────────────────────
    function syncPhysicsToVisual() {
        ballGroup.position.copy(ballBody.position);
        ballGroup.quaternion.copy(ballBody.quaternion);
    }

    function updateFog() {
        scene.fog.density = Math.max(0.0008, 0.006 - ballRadius * 0.00006);
    }

    // ── Game Loop ───────────────────────────────────────────
    var clock = new THREE.Clock();
    var chunkTimer = 0;

    function animate() {
        requestAnimationFrame(animate);

        if (!gameStarted) {
            renderer.render(scene, camera);
            return;
        }

        var dt = Math.min(clock.getDelta(), 0.05);
        var time = clock.getElapsedTime();

        world.step(1 / 60, dt, 5);

        applyMovement();
        updateGrowth(dt);
        updateCollisions();
        autoRotateCamera();
        updateCamera();
        updateMovingPlatforms(time);
        syncPhysicsToVisual();
        updateShadowCamera();
        updateFog();

        chunkTimer += dt;
        if (chunkTimer > 0.5) {
            chunkTimer = 0;
            updateChunks();
        }

        if (ballBody.position.y < ballRadius * 0.5) {
            ballBody.position.y = ballRadius * 0.5;
            ballBody.velocity.y = Math.max(ballBody.velocity.y, 0);
        }

        renderer.render(scene, camera);
    }

    // ── Resize ──────────────────────────────────────────────
    window.addEventListener('resize', function () {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    });

    // ── Start ───────────────────────────────────────────────
    function startGame(mode) {
        controlMode = mode;
        gameStarted = true;
        titleScreen.classList.add('hidden');
        hud.classList.add('visible');

        if (mode === 'voice') {
            hudVoice.classList.remove('hidden');
            controlsHint.querySelector('.hint-text').textContent = 'Katakan: Maju, Mundur, Kiri, Kanan, Berhenti';
            controlsHint.innerHTML = '<div class="hint-text" style="font-size: 1.2rem; letter-spacing: 1px;">🎙️ Katakan: Maju, Mundur, Kiri, Kanan, Stop</div>';
            setupVoiceRecognition();
        } else {
            hudVoice.classList.add('hidden');
        }

        controlsHint.classList.add('visible');
        clock.start();
        setTimeout(function () { controlsHint.classList.remove('visible'); }, 10000);
    }

    startBtnKeyboard.addEventListener('click', function () { startGame('keyboard'); });
    startBtnVoice.addEventListener('click', function () { startGame('voice'); });

    window.addEventListener('keydown', function (e) {
        if (!gameStarted && (e.key === 'Enter' || e.key === ' ')) startGame('keyboard');
    });

    // ── Init ────────────────────────────────────────────────
    createGround();
    createBall();
    for (var dx = -2; dx <= 2; dx++)
        for (var dz = -2; dz <= 2; dz++)
            generateChunk(dx, dz);
    animate();

})();
