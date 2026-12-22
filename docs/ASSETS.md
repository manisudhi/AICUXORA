# 3D Assets Provenance & Licensing (`docs/ASSETS.md`)

All 3D vehicle models rendered in `frontend/` are **custom procedural Three.js `BufferGeometry` assets** authored directly in this repository (`frontend/src/scene/vehicles.ts`), with vertex colors and dimensions matched to the SUMO `vType` definitions (`sumo_net/vtypes.add.xml`).

No external `.glb` files were downloaded, so no third-party asset licenses or CDN dependencies apply.

| Vehicle Type | SUMO Dimensions (`L × W`) | Source | License |
|---|---|---|---|
| `two_wheeler` | `2.0 m × 0.75 m` | Procedural (`frontend/src/scene/vehicles.ts`) | Repo-authored (MIT) |
| `auto_rickshaw` | `2.7 m × 1.35 m` | Procedural (`frontend/src/scene/vehicles.ts`) | Repo-authored (MIT) |
| `car` | `4.2 m × 1.75 m` | Procedural (`frontend/src/scene/vehicles.ts`) | Repo-authored (MIT) |
| `bus` | `10.5 m × 2.45 m` | Procedural (`frontend/src/scene/vehicles.ts`) | Repo-authored (MIT) |
| `ambulance` | `5.0 m × 1.95 m` | Procedural (`frontend/src/scene/vehicles.ts`) | Repo-authored (MIT) |
