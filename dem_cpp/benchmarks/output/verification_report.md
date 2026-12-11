# Phase 1 DEM Verification & Benchmark Report

- Reference particle: **5 mm plastic bead** ($R = 2.50\text{ mm}$, $\rho = 1100\text{ kg/m}^3$, $E = 1.0e+07\text{ Pa}$, $\nu = 0.35$)
- Contact model: Hertz-Mindlin + Type C elastic-plastic rolling resistance
- Numerical safeguards: `enable_kn_cap = False`, `enable_depenetration = False`
- Wall-clock execution time: `34.74 s`

## 1. Hertz-Mindlin Normal Impact (`01_normal_impact.csv`)

| $e_{\text{target}}$ | $e_{\text{sim}}$ | Rel Err | $\delta_{\max,\text{sim}}$ (mm) | $\delta_{\max,\text{Hertz}}$ (mm) | $t_{c,\text{sim}}$ (us) | $t_{c,\text{Hertz}}$ (us) |
|---:|---:|---:|---:|---:|---:|---:|
| 0.2 | 0.3247 | 62.338% | 0.0392 | 0.0616 | 440.0 | 362.5 |
| 0.4 | 0.4720 | 17.990% | 0.0456 | 0.0616 | 405.0 | 362.5 |
| 0.6 | 0.6323 | 5.388% | 0.0512 | 0.0616 | 385.0 | 362.5 |
| 0.8 | 0.8082 | 1.021% | 0.0565 | 0.0616 | 372.0 | 362.5 |
| 0.95 | 0.9505 | 0.056% | 0.0603 | 0.0616 | 365.0 | 362.5 |
| 0.999 | 0.9990 | 0.000% | 0.0616 | 0.0616 | 363.0 | 362.5 |

## 2. Oblique Impact (`02_oblique_impact.csv`)

| $\theta$ (deg) | $v_{x,\text{in}}$ (m/s) | $v_{x,\text{out}}$ (m/s) | $\omega_{\text{out}}$ (rad/s) | $\omega_{\text{slide,theory}}$ (rad/s) | $\omega/\omega_{\text{slide}}$ | Regime |
|---:|---:|---:|---:|---:|---:|:---|
| 10 | 0.0882 | 0.0736 | 14.59 | 360.00 | 0.0405 | sticking_microslip |
| 20 | 0.1820 | 0.1484 | 33.55 | 360.00 | 0.0932 | sticking_microslip |
| 30 | 0.2887 | 0.2145 | 74.15 | 360.00 | 0.2060 | sticking_microslip |
| 45 | 0.5000 | 0.3252 | 174.78 | 360.00 | 0.4855 | sticking_microslip |
| 60 | 0.8660 | 0.5575 | 308.55 | 360.00 | 0.8571 | sticking_microslip |
| 75 | 1.8660 | 1.5044 | 361.63 | 360.00 | 1.0045 | gross_sliding |

## 3. Inclined Plane Sliding & Type C Rolling Resistance (`03_incline_and_rolling.csv`)

| Subtest | Case | Simulated | Theory | Rel Err (%) | Unit |
|:---|:---|---:|---:|---:|:---|
| incline_sliding | `theta=15deg_mus=0.4` | 0.0 | 0.0 | 0.00% | m/s^2 |
| incline_sliding | `theta=20deg_mus=0.4` | 0.0 | 0.0 | 0.00% | m/s^2 |
| incline_sliding | `theta=25deg_mus=0.4` | 0.58933 | 0.58933 | 0.00% | m/s^2 |
| incline_sliding | `theta=30deg_mus=0.4` | 1.5062 | 1.5062 | 0.00% | m/s^2 |
| incline_sliding | `theta=40deg_mus=0.4` | 3.29866 | 3.29866 | 0.00% | m/s^2 |
| type_c_rolling_stop | `mu_r=0.05_vx0=0.3` | 0.12848 | 0.12848 | 0.00% | m |
| type_c_rolling_stop | `mu_r=0.10_vx0=0.3` | 0.06424 | 0.06424 | 0.00% | m |
| type_c_rolling_stop | `mu_r=0.20_vx0=0.3` | 0.03212 | 0.03212 | 0.00% | m |

## 4. Velocity Verlet Timestep Convergence (`04_timestep_convergence.csv`)

| $\Delta t / \Delta t_R$ | $\Delta t_{\text{sub}}$ (us) | Energy Err vs Ref (J) | Observed Order $p$ |
|---:|---:|---:|---:|
| 0.4 | 56.250 | 8.004e-08 |  |
| 0.2 | 28.125 | 2.109e-08 | 1.924 |
| 0.1 | 14.516 | 2.021e-09 | 3.384 |
| 0.05 | 7.258 | 5.571e-10 | 1.859 |
| 0.025 | 3.629 | 1.788e-10 | 1.64 |

## 5. Rotating CAD Mesh & Shared-Edge Deduplication (`05_rotating_mesh_verification.csv`)

| Case | Boundary | $N_\theta$ | Dedup | Primary Metric | Value | Mean Torque (N·m) | Max Overlap (%) | Dedup Count |
|:---|:---|---:|:---:|:---|---:|---:|---:|---:|
| `seam_bounce_dedup_ON` | 2tri_shared_edge | 2 | True | post_bounce_energy_rel_err_pct | 0.0696 |  | 3.0339 | 344 |
| `seam_bounce_dedup_OFF` | 2tri_shared_edge | 2 | False | post_bounce_energy_rel_err_pct | -3.2296 |  | 2.2794 | 0 |
| `analytic_cylinder` | analytic_CylinderWall3D | 0 | True | dynamic_repose_deg | 43.314 | 0.001775 | 2.3347 | 0 |
| `mesh_ntheta_24_dedup_ON` | triangulated_MeshPart3D | 24 | True | dynamic_repose_deg | 41.766 | 0.001729 | 2.1635 | 0 |
| `mesh_ntheta_48_dedup_ON` | triangulated_MeshPart3D | 48 | True | dynamic_repose_deg | 42.163 | 0.001741 | 2.3768 | 0 |
| `mesh_ntheta_96_dedup_ON` | triangulated_MeshPart3D | 96 | True | dynamic_repose_deg | 42.279 | 0.001741 | 2.6926 | 0 |
| `mesh_ntheta_192_dedup_ON` | triangulated_MeshPart3D | 192 | True | dynamic_repose_deg | 44.158 | 0.001799 | 2.0072 | 0 |
| `mesh_ntheta_48_dedup_OFF` | triangulated_MeshPart3D | 48 | False | dynamic_repose_deg | 42.163 | 0.001741 | 2.3768 | 0 |

## 6. Soft-Sphere Modulus & Timestep Sensitivity (`06_soft_sphere_sensitivity.csv`)

| $E$ (Pa) | $\Delta t / \Delta t_R$ | $\Delta t_{\text{sub}}$ (us) | Dynamic Repose (deg) | Mean Torque (N·m) | Max Overlap (%) |
|---:|---:|---:|---:|---:|---:|
| 5.0e+06 | 0.2 | 41.003 | 40.877 ± 2.496 | 0.001669 | 2.8898 |
| 5.0e+06 | 0.1 | 20.501 | 38.898 ± 2.267 | 0.001626 | 2.9428 |
| 2.0e+07 | 0.2 | 20.501 | 39.939 ± 4.003 | 0.001676 | 1.5888 |
| 2.0e+07 | 0.1 | 10.251 | 40.382 ± 2.203 | 0.001668 | 1.3492 |
| 1.0e+08 | 0.2 | 9.168 | 41.237 ± 1.458 | 0.001678 | 0.9366 |
| 1.0e+08 | 0.1 | 4.584 | 39.222 ± 2.281 | 0.001644 | 0.8483 |
