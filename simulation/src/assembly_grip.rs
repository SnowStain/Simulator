//! Side grips for the three keyed orientations of a virtual energy unit.
use super::{arm_ik, arm_points, limit_arm_workspace, q, Robot, Value};
use rapier3d::na::{Point3, Vector3};

/// Keep the original grip if it reaches the waist. Otherwise compare the
/// actual tool centres after the same joint and workspace stops as the servo.
pub(crate) fn feed(
    r: &Robot,
    arm: &Value,
    point: [f64; 3],
    nominal: [f64; 3],
    axis: [f64; 3],
    tolerance: f64,
) -> [f64; 3] {
    let local = q(r).inverse();
    let at = Point3::from(local * (Vector3::from(point) - Vector3::new(r.x, r.y, r.z)));
    let miss = |dir: Vector3<f64>| {
        // Roll and jaw opening do not move the tip.
        let joints = limit_arm_workspace(arm, arm_ik(arm, at, local * dir, 0.0, 0.0));
        (arm_points(arm, &joints)[3] - at).norm_squared()
    };
    let f = Vector3::from(nominal);
    let mut best = f;
    let mut error = miss(f);
    // Do not re-index a usable grip for a sub-tolerance improvement.
    if error <= tolerance * tolerance {
        return nominal;
    }
    // The side rails repeat every 120 degrees around the bore. Resolve
    // numerical ties in a fixed order so a parked wrist cannot chatter.
    let side = Vector3::from(axis).cross(&f) * (3.0_f64.sqrt() / 2.0);
    for dir in [side - f * 0.5, -side - f * 0.5] {
        if error <= 1e-12 {
            break;
        }
        let residual = miss(dir);
        if residual + 1e-12 < error {
            best = dir;
            error = residual;
        }
    }
    best.into()
}

/// Minimum residual for the measured 2712 rig at the active pin. The
/// shoulder yoke stays level as the 286 mm spine pitches. Waist yaw aligns
/// the active shoulder, and the wrist turns about the two jaw pads.
pub(crate) fn dual_reach_error(r: &Robot, point: [f64; 3]) -> f64 {
    let local = q(r).inverse() * (Vector3::from(point) - Vector3::new(r.x, r.y, r.z));
    let radius = (local.x - 0.117).hypot(local.y);
    let height = local.z - 0.373;
    let pitch = std::f64::consts::FRAC_PI_6;
    let (s, c) = pitch.sin_cos();
    let shoulder_radius = (0.286 * s).hypot(0.128);
    let shoulder_height = 0.286 * c;
    // For a very high target the nearest shoulder may be inside the arc.
    let sphere = 0.286_f64.hypot(0.128);
    let distance = if height > 0.0 && radius * shoulder_height < height * shoulder_radius {
        (radius.hypot(height) - sphere).abs()
    } else {
        (radius - shoulder_radius).hypot(height - shoulder_height)
    };
    (distance - (0.212 + 0.201 + 0.121 - 0.0001)).max(0.)
}

/// Aim the heavy wrist at the moving grip, allowing for the slope under the chassis.
/// Only the feed direction is steered. The pin, grip centre, roll and all servo
/// limits remain those used by the referee and the physical arm.
pub(crate) fn wrist_feed(
    r: &Robot,
    arm: &Value,
    point: [f64; 3],
    nominal: [f64; 3],
) -> [f64; 3] {
    use super::{arm_limit, n, p3};
    use std::f64::consts::{PI, TAU};
    let chassis = q(r);
    let local = chassis.inverse();
    let at = Point3::from(local * (Vector3::from(point) - Vector3::new(r.x, r.y, r.z)));
    let dir = local * Vector3::from(nominal);
    let miss = |feed| {
        let joints = limit_arm_workspace(arm, arm_ik(arm, at, feed, 0.0, 0.0));
        (arm_points(arm, &joints)[3] - at).norm_squared()
    };
    let error = miss(dir);
    if error < 1e-12 {
        return nominal;
    }
    let offset = at - p3(&arm["base_m"]);
    let reach = offset.x.hypot(offset.y);
    let length = n(arm, "tool_length_m");
    if reach <= length || length <= 0.0 {
        return nominal;
    }
    let height = at.z - n(arm, "shoulder_rest_z_m");
    let (low, high) = arm_limit(arm, 1);
    let pitch = dir.z.clamp((height - high) / length, (height - low) / length).clamp(-1.0, 1.0);
    let horizontal = (1.0 - pitch * pitch).sqrt();
    let tool = length * horizontal;
    let bearing = offset.y.atan2(offset.x);
    // Triangle at the wrist. Respect both the swivel and boom stops.
    let stop = arm_limit(arm, 3).1;
    let mut turn = stop - (stop.sin() * tool / reach).asin();
    if tool > 1e-9 {
        let boom = arm_limit(arm, 2).1;
        let cosine = (reach * reach + tool * tool - boom * boom) / (2.0 * reach * tool);
        turn = turn.min(cosine.clamp(-1.0, 1.0).acos());
    }
    let delta = (dir.y.atan2(dir.x) - bearing + PI).rem_euclid(TAU) - PI;
    let (s, c) = (bearing + delta.clamp(-turn, turn)).sin_cos();
    let adjusted = Vector3::new(horizontal * c, horizontal * s, pitch);
    let adjusted_error = miss(adjusted);
    if r.design_slot() == 2711 && adjusted_error > 1e-12 {
        // At the near stop the wrist must bend farther to leave the
        // minimum boom length. Solve the inner radius of the same annulus.
        let (short, _) = arm_limit(arm, 2);
        if tool > 1e-9 && reach < short + tool {
            let cos_min = (reach * reach + tool * tool - short * short) / (2.0 * reach * tool);
            let min_turn = cos_min.clamp(-1., 1.).acos();
            if min_turn <= turn {
                let (sn, cs) = (bearing + delta.signum() * min_turn).sin_cos();
                let near = Vector3::new(horizontal * cs, horizontal * sn, pitch);
                if miss(near) < adjusted_error.min(error) { return (chassis * near).into(); }
            }
            // A vertical feed can also leave the boom above its short stop.
            if reach >= short {
                let vertical = Vector3::new(0., 0., if height >= length { 1. } else { -1. });
                if miss(vertical) < adjusted_error.min(error) { return (chassis * vertical).into(); }
            }
        }
    }
    if adjusted_error < error { (chassis * adjusted).into() } else { nominal }
}
