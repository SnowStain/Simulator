//! Replaceable estimates for the drive wheel and M3508 stator.
//! Temperature is an effective winding/case node, not a sensor reading.
use super::*;
const AMBIENT: f64 = 25.;
const CAPACITY: f64 = 0.120 * (0.5 * 385. + 0.5 * 900.);
const AREA: f64 = std::f64::consts::PI * 0.035 * (0.050 + 0.035 / 2.);
const RESISTANCE: f64 = 0.194;
const LIMIT: f64 = 125.;
pub(crate) fn cold() -> [f64; 4] {
    [AMBIENT; 4]
}
pub(super) fn scale(t: f64) -> f64 {
    ((LIMIT - t) / 20.).clamp(0., 1.)
}
pub(super) fn tick(r: &mut Robot, d: &Value) -> f64 {
    let mut extra = 0.;
    let efficiency = n(d, "drive_efficiency");
    let convection = (10. + 10. * r.vx.hypot(r.vy).sqrt()) * AREA;
    for k in 0..4 {
        let t = &mut r.winding_c[k];
        let heat = r.wheel_current_a[k].powi(2) * RESISTANCE * (1. + 0.00393 * (*t - 20.));
        *t += PHYSICS_DT * (heat - convection * (*t - AMBIENT)) / CAPACITY;
        let work = r.wheel_work_w[k];
        let included = if work >= 0. {
            work * (1. / efficiency - 1.)
        } else {
            -work * (1. - efficiency)
        };
        extra += (heat - included).max(0.);
    }
    extra
}
pub(super) fn tread_inertia(d: &Value) -> f64 {
    let radius = n(d, "wheel_radius_m");
    // Volume integral of r^2 for the 3.0 tyre CAD, in m^5.
    // Same rubber density estimate as the other treads.
    if d["slot"] == 305 || d["slot"] == 2735 {
        return 1100. * 1.5009429006468055e-7;
    }
    let width = n(d, "wheel_width_m");
    1100. * std::f64::consts::TAU * radius.powi(3) * width * width * 0.25
}
pub(super) fn speed(r: &Robot, d: &Value, k: usize, rolling: f64) -> f64 {
    let radius = n(d, "wheel_radius_m");
    let load = r.wheel_loads_n[k];
    let ratio = if d["chassis_type"] == "mecanum" {
        3591. / 187.
    } else {
        268. / 17.
    };
    let kt = 0.3 * 187. / 3591. * ratio;
    let torque = r.wheel_current_a[k] * kt;
    // Thin annular tread, width/4 effective thickness. Coulomb limit is
    // already applied to patch force. Invert a linear brush below saturation.
    let inertia = tread_inertia(d);
    let mass = inertia / (radius * radius);
    let previous = r.wheel_angular_velocity[k];
    if load <= 1e-6 {
        return previous
            / (1. + PHYSICS_DT * 0.01 * mass * 9.81 * radius / (inertia * previous.abs().max(1.)));
    }
    let grip = load * n(d, "tire_friction") * radius;
    let slope = grip / (0.1 * rolling.abs().max(0.5 / radius));
    let slip = (torque / slope).clamp(-0.1 * rolling.abs(), 0.1 * rolling.abs());
    let delta = (rolling + slip - previous)
        .clamp(-grip * PHYSICS_DT / inertia, grip * PHYSICS_DT / inertia);
    previous + delta
}
#[test]
fn stall_heats_and_limits_then_cools() {
    let mut m = Engine::new(42, 420., "rmuc2027").unwrap();
    let r = &mut m.robots[0];
    let d = &config().robot_designs[&r.design_slot().to_string()];
    r.wheel_current_a = [20., 0., 0., 0.];
    for _ in 0..120 {
        assert!(tick(r, d) > 0.);
    }
    let peak = r.winding_c[0];
    assert!(peak > AMBIENT && r.winding_c[1] == AMBIENT);
    r.wheel_current_a = [0.; 4];
    for _ in 0..120 {
        tick(r, d);
    }
    assert!(r.winding_c[0] < peak);
    assert_eq!(scale(AMBIENT), 1.);
    assert_eq!(scale(LIMIT), 0.);
    assert_eq!(scale(LIMIT - 10.), 0.5);
}
