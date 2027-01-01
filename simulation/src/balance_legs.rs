//! Serial-leg actuators. Only the tyre contact loop can apply vertical force.
//! No part of the controller writes a body pose, velocity or landing time.
use super::*;

// The virtual legs resolve the two independent sagittal modes in RM27's
// linearization. Rapier owns translation, yaw, body inertia and both contacts.
include!("balance_model.in");

fn interpolate<const N: usize>(rows: &[[[f64; N]; 10]; 6], i: usize, w: &[f64; 6]) -> [f64; N] {
    std::array::from_fn(|j| (0..6).map(|k| rows[k][i][j] * w[k]).sum())
}
fn dot<const N: usize>(a: &[f64; N], b: &[f64; N]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

#[derive(Default, Clone, Copy)]
struct MeshPlay {
    // Motor travel referred to the output shaft, relative to the tyre.
    offset: f64,
    free_rate: f64,
    sensor_delta: f64,
}

impl MeshPlay {
    fn transmit(&mut self, torque: f64, half: f64, inertia: f64) -> f64 {
        let old = self.offset;
        let dt = PHYSICS_DT;
        let a = torque / inertia;
        let travel = self.free_rate * dt + 0.5 * a * dt * dt;
        self.offset = (old + travel).clamp(-half, half);
        self.sensor_delta = (self.offset - old) / dt;
        if self.offset.abs() < half {
            self.free_rate += a * dt;
            return 0.;
        }
        // Solve the time of tooth contact within this substep. An inelastic
        // impact dissipates free rotor motion, it never teleports the wheel.
        let impact = (self.free_rate.powi(2) + 2. * a * (self.offset - old))
            .max(0.)
            .sqrt();
        let denom = impact + self.free_rate * travel.signum();
        let lost = if denom > 0. {
            2. * (self.offset - old).abs() / denom
        } else {
            0.
        };
        self.free_rate = 0.;
        torque * (1. - lost / dt).clamp(0., 1.)
    }
}

// RoboController::CalcJacob, CalcMotorTorque and SetMotorTorque.
// The perpendicular distance of the knee to the virtual leg is b sin(alpha).
// Use the actual lower link of each chassis, including ORIGIN's shorter pair.
const LEG_GEAR: f64 = 19. / 16.;
const GAS_N: f64 = 130.;
pub(super) fn jacobian(length: f64, knee_offset: f64, lower: f64) -> f64 {
    0.5 * length * knee_offset / (lower * lower - knee_offset * knee_offset).sqrt()
}

// Reserve the axial component on both motors. Equal-sign pitch torque
// shares the remaining headroom, with opposite signs for the axial load.
pub(super) fn hip_limit(arm: f64, support: f64) -> f64 {
    let axial = arm * (support - GAS_N).clamp(-1000., 1000.);
    2. * (40. * LEG_GEAR - axial.abs()).max(0.)
}

pub(super) fn leg_currents(right: bool, arm: f64, support: f64, hip: f64) -> [f64; 2] {
    let moment = arm * (support - GAS_N).clamp(-1000., 1000.);
    let sign = if right { -1. } else { 1. };
    [moment, -moment].map(|m| {
        let shaft = (m + 0.5 * hip) * sign / LEG_GEAR;
        joint_motor::J8009.current(shaft.clamp(-40., 40.))
    })
}

// M3508::Update converts output Nm to a signed C620 word, truncating toward
// zero. Motor polarity is undone at the mirrored wheel before tyre contact.
fn wheel_command(torque: f64, left: bool) -> f64 {
    const MAX: f64 = 20. * (0.3 * 187. / 3591.) * (268. / 17.);
    let signed = if left { -torque } else { torque };
    let raw = (signed.clamp(-MAX, MAX) / MAX * 16384.) as i16;
    let shaft = f64::from(raw) * MAX / 16384.;
    if left { -shaft } else { shaft }
}

#[derive(Clone, Copy, Default)]
struct Station {
    dwell: f64,
    noise: u32,
    fast: f64,
    slow: f64,
    filtered_speed: f64,
}

impl Station {
    const SETTLE: f64 = 2.;

    fn active(&self) -> bool { self.dwell >= Self::SETTLE }

    fn reset(&mut self) {
        *self = Self { noise: self.noise, ..Default::default() };
    }

    // A perfectly symmetric numerical plant has no disturbance for the weak
    // s feedback to correct. Represent residual common wheel load in the
    // virtual leg dynamics. This is a fitted disturbance, not encoder noise
    // or additional gearbox clearance. No clock-driven position reference.
    fn load(&mut self, slot: usize) -> f64 {
        if self.noise == 0 { self.noise = (slot as u32 + 1).wrapping_mul(0x9e3779b9); }
        self.noise ^= self.noise << 13;
        self.noise ^= self.noise >> 17;
        self.noise ^= self.noise << 5;
        let sample = self.noise as f64 / u32::MAX as f64 * 2. - 1.;
        self.fast += PHYSICS_DT / 0.18 * (sample - self.fast);
        self.slow += PHYSICS_DT / 0.85 * (self.fast - self.slow);
        (2.35 * (self.fast - self.slow)).clamp(-0.34, 0.34)
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Controller {
    station: Station,
    speed_ref: Option<f64>,
    displacement: f64,
    state: [f64; 10],
    gears: [MeshPlay; 2],
    pub hip: f64,
    previous_hip: [f64; 2],
    slip: [f64; 2],
}

#[derive(Default)]
pub(super) struct Output {
    pub pitch: f64,
    pub hip_torque: f64,
    pub differential: f64,
    pub drive: f64,
    pub turn: f64,
}

impl Controller {
    pub fn station(&mut self, eligible: bool, speed: f64) -> bool {
        let threshold = if self.station.active() { 0.15 } else { 0.02 };
        if !eligible || speed > threshold {
            self.station.reset();
            return false;
        }
        if !self.station.active() {
            self.station.dwell += PHYSICS_DT;
            if !self.station.active() { return false; }
            self.displacement = 0.;
        }
        true
    }

    pub fn disengage(&mut self) {
        self.station.reset();
        self.speed_ref = None;
        self.state = [0.; 10];
        self.displacement = 0.;
        self.hip = 0.;
        self.previous_hip = [0.; 2];
        self.slip = [0.; 2];
        for gear in &mut self.gears {
            gear.sensor_delta = 0.;
            gear.free_rate = 0.;
        }
    }

    pub fn step(
        &mut self,
        r: &Robot,
        d: &Value,
        request: f64,
        yaw_error: f64,
        yaw_rate: f64,
    ) -> Output {
        let radius = n(d, "wheel_radius_m");
        let track = n(d, "track_m");
        // M3508.cpp feeds integer rotor RPM, integrated in UpdateWheelVariables.
        // No encoder on the output. A free tooth crossing is visible to the motor.
        let unit = std::f64::consts::TAU / 60. * 17. / 268.;
        let tread = [0, 1].map(|i| {
            ((r.wheel_angular_velocity[i] + self.gears[i].sensor_delta) / unit).round() * unit * radius
        });
        let mut measured = 0.5 * (tread[0] + tread[1]);
        let holding = self.station.active();
        let residual = if holding {
            // WheelMotors.SetSpeedFdbFilterTau(0.04) before integrating s.
            let s = &mut self.station;
            s.filtered_speed += PHYSICS_DT / (0.04 + PHYSICS_DT) * (measured - s.filtered_speed);
            measured = s.filtered_speed;
            s.load(r.slot as usize + if r.team == "blue" { 8 } else { 0 })
        } else { 0. };
        let reference = self.speed_ref.get_or_insert(measured);
        let braking = request.abs() < reference.abs() && request * (*reference) >= 0.;
        *reference = approach(
            *reference,
            request,
            PHYSICS_DT * if braking { 6. } else { 4. },
        );
        let limit = n(d, "motor_force_max_n") / (r.mass_kg * BALANCE_GAIN);
        *reference = reference.clamp(measured - limit, measured + limit);
        if reference.abs() > 0.05 {
            self.displacement = 0.;
        } else {
            self.displacement += measured * PHYSICS_DT;
        }
        let l = r.legs[1].clamp(0.116, 0.35);
        let rr = r.legs[0].clamp(0.116, 0.35);
        let w = [1., l, l * l, rr, rr * rr, l * rr];
        let gain: [[f64; 10]; 4] = std::array::from_fn(|i| {
            std::array::from_fn(|j| (0..6).map(|k| K[k][i][j] * w[k]).sum())
        });
        let a = [5, 7, 9].map(|i| interpolate(&A, i, &w));
        let b = [5, 7, 9].map(|i| interpolate(&B, i, &w));
        let x = &mut self.state;
        // Keep the s column soft near the stop. Recover authority smoothly
        // outside the requested +/-25 mm band without clipping the odometry.
        let s_gain = if holding {
            0.75 * (1. + (self.displacement / 0.025).powi(2).min(3.))
        } else { 1. };
        x[0] = self.displacement * s_gain;
        x[1] = measured - *reference;
        x[2] = yaw_error;
        x[3] = yaw_rate;
        // Integrate fast leg and body modes below 1 ms. The four outputs are
        // W_L,W_R,T_L,T_R, whereas the contact solver orders right first.
        let mut u = [0.; 4];
        let dt = PHYSICS_DT / 9.;
        for _ in 0..9 {
            u = gain.map(|row| -dot(&row, x));
            let acc: [f64; 3] = std::array::from_fn(|j| dot(&a[j], x) + dot(&b[j], &u)
                + (b[j][0] + b[j][1]) * residual);
            for (j, i) in [5, 7, 9].into_iter().enumerate() {
                x[i - 1] += dt * x[i];
                x[i] += dt * acc[j];
            }
        }
        // RoboController::PredictSlipCompensation uses the measured velocities
        // (not their setpoint errors) and half the previous joint torque sum.
        let mut absolute = *x;
        absolute[1] = measured;
        absolute[3] = r.angular_velocity[2];
        let input = [u[0], u[1], self.previous_hip[0], self.previous_hip[1]];
        let predict = |i: usize| absolute[i] + dt * (dot(&interpolate(&A, i, &w), &absolute)
            + dot(&interpolate(&B, i, &w), &input));
        let speed = predict(1);
        let yaw = predict(3) * 0.5 * track;
        self.slip = [(speed + yaw - tread[0]) * 8., (speed - yaw - tread[1]) * 8.];
        self.previous_hip = [0.5 * u[2], 0.5 * u[3]];
        let hold = n(d, "pitch_hold_rad");
        self.hip = (0.5 * (x[4] + x[6]) + x[8]).clamp(-hold, hold);
        if request == 0. && self.hip.abs() < 0.5 * n(d, "wheel_backlash_deg").to_radians() {
            self.hip = 0.;
        }
        Output {
            pitch: x[8].clamp(-hold, hold),
            hip_torque: u[2] + u[3],
            differential: 0.5 * (u[3] - u[2]),
            drive: (u[0] + u[1]) / radius,
            turn: (u[1] - u[0] + self.slip[0] - self.slip[1]) * track / (2. * radius),
        }
    }

    pub fn mesh(&mut self, d: &Value, drive: f64, yaw: f64) -> (f64, f64) {
        let radius = n(d, "wheel_radius_m");
        let track = n(d, "track_m");
        let half = 0.5 * n(d, "wheel_backlash_deg").to_radians();
        // Use the CAD tread inertia as an output-referred estimate until a rotor measurement is available.
        let inertia = drive_heat::tread_inertia(d);
        // The common correction follows the traction channel. Differential
        // feedback enters Output::turn before the heading servo, otherwise
        // a requested spin is mistaken for slip and braked twice.
        let common = 0.5 * (self.slip[0] + self.slip[1]);
        let [right, left] = [0, 1].map(|k| {
            let force = drive * 0.5 + if k == 0 { yaw / track } else { -yaw / track };
            self.gears[k].transmit(wheel_command(force * radius + common, k == 1), half, inertia) / radius
        });
        (right + left, (right - left) * track * 0.5)
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
pub(super) enum Stroke {
    #[default]
    Idle,
    Push {
        remaining: f64,
        strength: f64,
        step: bool,
    },
    Tuck { remaining: f64, high: bool },
    Retract,
    Reach,
}

impl Stroke {
    pub(super) fn begin(d: &Value, strength: f64) -> Self {
        Self::Push {
            remaining: n(d, "jump_duration_s"),
            strength,
            step: false,
        }
    }

    pub(super) fn step(d: &Value, strength: f64) -> Self {
        Self::Push { remaining: n(d, "jump_duration_s"), strength, step: true }
    }

    /// Jump motors run through free travel. Only automatic stairs require
    /// continuous support from both tyres.
    pub(super) fn advance(&mut self, cmd: &mut f64, d: &Value, r: &Robot, vz: f64, wanted: f64) {
        let speed = n(d, "leg_speed_mps");
        let mut travel = speed * PHYSICS_DT;
        let max = n(d, "leg_max_m");
        let min = n(d, "leg_min_m");
        match self {
            Self::Push { step: true, .. } if (r.wheel_loads_n[0] > 0.) != (r.wheel_loads_n[1] > 0.) => {
                *cmd = r.legs[0].max(r.legs[1]).clamp(min, max);
                *self = Self::Idle;
            }
            Self::Push { remaining, strength, step }
                if *remaining <= 0.
                    || (*step && r.wheel_loads_n[..2].iter().all(|load| *load <= 0.))
                    || r.legs.iter().all(|l| *l >= max - 1e-8) =>
            {
                // Start retracting at the measured axle length, not the
                // unloaded spring setting.
                *cmd = r.legs[0].max(r.legs[1]).clamp(min, max);
                // Stairs need a prompt reach for the next tread. For a jump,
                // keep the tyres clear of the lip through the apex instead.
                let high = *strength >= 0.5;
                *self = if *step {
                    Self::Retract
                } else {
                    // RoboController JUMP_SMALL / JUMP_BIG air times are
                    // upper bounds. The big-jump preset is provisional.
                    Self::Tuck { remaining: if high { 0.65 } else { 0.20 }, high }
                };
            }
            Self::Tuck { remaining, .. } => {
                *remaining -= PHYSICS_DT;
                // Allow early contact on a raised deck. On a drop, leave
                // compression travel before descent outruns leg extension.
                if vz <= 0. && r.wheel_loads_n[..2].iter().any(|load| *load > 0.) {
                    *self = Self::Idle;
                } else if *remaining <= 0. || vz <= -speed {
                    *self = Self::Reach;
                }
            }
            Self::Retract if vz <= 0. => *self = Self::Reach,
            Self::Reach if r.wheel_loads_n[..2].iter().any(|l| *l > 0.) => *self = Self::Idle,
            _ => {}
        }
        let target = match self {
            Self::Push { .. } | Self::Reach => max,
            Self::Tuck { high: true, .. } => {
                // ApplyJumpLegControl limits each airborne length ramp to 2 m/s.
                travel = 2. * PHYSICS_DT;
                0.15_f64.clamp(min, max)
            }
            Self::Retract | Self::Tuck { high: false, .. } => min,
            Self::Idle => wanted,
        };
        let previous = *cmd;
        *cmd = approach(previous, target, travel);
        // A loaded damper follows compression. Do not retract a supporting
        // wheel faster than the hip descends during impact.
        if *self == Self::Idle && vz < 0. && r.wheel_loads_n[..2].iter().any(|load| *load > 0.) {
            // Keep the contact just inside the shape cast at the end of travel.
            let reach = r.legs[0].max(r.legs[1]) + 1e-5;
            *cmd = (*cmd).max(reach.min(previous));
        }
    }

    pub(super) fn demand(&mut self, d: &Value, mass: f64) -> Option<(f64, f64)> {
        let Self::Push {
            remaining,
            strength,
            ..
        } = self
        else {
            return None;
        };
        // Unload the last 15% of the motor pulse progressively. This is a
        // controller setting, not a correction based on the height reached.
        let release = 0.15 * n(d, "jump_duration_s");
        let scale = ((*remaining - 0.5 * PHYSICS_DT) / release).clamp(0., 1.);
        *remaining -= PHYSICS_DT;
        let force = 0.5 * mass * 9.81 * (1. + n(d, "jump_thrust_gain") * *strength);
        Some((force, scale))
    }
}

pub(super) struct Ledge {
    pub gap: f64,
    pub rise: f64,
    pub stairs: bool,
}

impl Ledge {
    /// Reduce the requested drive speed through the normal wheel controller.
    /// A narrow tread has less room for the next contact and compression.
    pub fn speed_limit(&self, d: &Value) -> f64 {
        let approach = n(d, "leg_speed_mps") * if self.stairs { 0.4 } else { 1. };
        let left = (self.gap - self.launch_gap(d, approach) - 0.3).max(0.);
        approach + left * 1.5
    }

    pub fn launch_gap(&self, d: &Value, speed: f64) -> f64 {
        // Allow the wheel to start folding before it reaches the vertical face.
        let radius = n(d, "wheel_radius_m");
        let stroke = speed * n(d, "jump_duration_s");
        // Paired with the high approach stance. Earlier takeoff leaves
        // the tyres short of the next narrow tread at the stair speed.
        if self.stairs && d["slot"] == 305 {
            return 0.210;
        }
        (1.25 * radius + stroke).max(stroke * 2.15)
    }
}
// RM27 RobotModel.hpp constSet: -(T_L + T_R), columns 8 and 9.
// The game has one pitch DOF. Retain its calibrated nominal torque and
// schedule the two gains independently with the measured linkage lengths.
pub(super) fn pitch_scale(legs: [f64; 2]) -> (f64, f64) {
    let gains = |l: f64, r: f64| {
        let w = [1., l, l * l, r, r * r, l * r];
        let g = |j: usize| {
            -(0..6)
                .map(|k| (K[k][2][j] + K[k][3][j]) * w[k])
                .sum::<f64>()
        };
        (g(8), g(9))
    };
    let [r, l] = legs.map(|v| v.clamp(0.116, 0.35));
    let (p, d) = gains(l.min(r), l.max(r));
    let (p0, d0) = gains(0.18, 0.18);
    // Preserve a damping floor at full compression.
    (p / p0, (d / d0).max(0.75))
}

// The game commands unloaded length. Subtract static sag before the
// common height loop, and remove the spring term already in both patches.
// Keep contact damping and hard stops in the tyre solver.
pub(super) fn height_trim(command: f64, lengths: [f64; 2], weight: f64, stiffness: f64) -> f64 {
    let compression = command - 0.5 * (lengths[0] + lengths[1]);
    let error = compression - 0.5 * weight / stiffness;
    let velocity = (25. * error).clamp(-2., 2.);
    0.5 * weight + 100. * velocity - stiffness * compression
}

#[derive(Default, Clone, Copy)]
pub(super) struct RollPid {
    integral: f64,
}

impl RollPid {
    // CalcCommonHeightForce: add/subtract a differential velocity to the
    // common height loop. The contact solver orders the right leg first.
    pub fn transfer(&mut self, roll: f64, target: f64, damping_nm: f64, lengths: [f64; 2],
                    track: f64, loads: [f64; 2]) -> f64 {
        let error = roll - target;
        // Subtract the length difference already accounted for by the
        // chassis tilt. Integrate persistent terrain bias, not turn banking.
        let split = lengths[0] - lengths[1] + track * roll.tan();
        if split.abs() < 0.002 {
            self.integral = 0.;
        } else {
            let proposed = (self.integral + 40. * error * PHYSICS_DT).clamp(-0.3,0.3);
            let velocity = 20. * error + proposed;
            let force = 100. * velocity + damping_nm / track;
            let limited = roll_transfer(velocity/20.,damping_nm,track,loads);
            if (force-limited)*error <= 0. {
                self.integral = proposed;
            }
        }
        roll_transfer(error + self.integral/20.,damping_nm,track,loads)
    }
}

// Transfer load between real tyre patches. A positive roll raises the
// left wheel (index 1). Neither tyre can pull on the floor.
pub(super) fn roll_transfer(roll: f64, damping_nm: f64, track: f64, loads: [f64; 2]) -> f64 {
    let velocity = (20. * roll).clamp(-3., 3.);
    let force = 100. * velocity + damping_nm / track;
    let limit = 25. / track;
    force.clamp(-limit.min(loads[0]), limit.min(loads[1]))
}

#[cfg(test)]
mod feedback_tests {
    use super::*;
    #[test]
    fn balance_motor_commands_follow_the_serial_jacobian_and_c620() {
        // Reconstruct the controller's joint angles independently from the
        // CAD links and recover both the axial force and the hip moment.
        for (a, b) in [(0.21_f64, 0.25_f64), (0.1855, 0.22083333333333333)] {
            for beta in [0.9_f64, 1.3, 1.6] {
                let alpha = (a * beta.sin() / b).asin();
                let length = a * beta.cos() + b * alpha.cos();
                let arm = jacobian(length, a * beta.sin(), b);
                assert!((arm - 0.5 * length * alpha.tan()).abs() < 1e-12);
                let left = leg_currents(false, arm, 170., 8.);
                let right = leg_currents(true, arm, 170., 8.);
                assert_eq!(left, right.map(|a| -a));
                let [front, rear] = left.map(|a| a * 1.261575 * 19. / 16.);
                assert!((front + rear - 8.).abs() < 1e-10);
                assert!(((front - rear) / (2. * arm) + 130. - 170.).abs() < 1e-10);
                assert!(hip_limit(arm, 170.) < hip_limit(arm, 130.));
            }
        }
        let max = 20. * 0.3 * 187. / 3591. * 268. / 17.;
        for left in [false, true] {
            for sign in [-1., 1.] {
                assert!((wheel_command(sign * 2. * max, left) - sign * max).abs() < 1e-12);
                let command = wheel_command(sign * max * 12.75 / 16384., left);
                assert!((command - sign * max * 12. / 16384.).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn balance_reversal_crosses_configured_play() {
        for id in ["305", "2735"] {
            let d = &config().robot_designs[id];
            let r = n(d, "wheel_radius_m");
            let half = n(d, "wheel_backlash_deg").to_radians() * 0.5;
            let inertia = drive_heat::tread_inertia(d);
            assert_eq!(r, 0.061);
            assert_eq!(n(d, "wheel_width_m"), 0.025);
            assert!((2. * half * r - 0.00010646508).abs() < 1e-10);
            let mut gear = MeshPlay::default();
            assert!(gear.transmit(1., half, inertia) < 1.);
            assert_eq!(gear.transmit(1., half, inertia), 1.);
            let crossing = gear.transmit(-1., half, inertia);
            assert!((-1.0..0.).contains(&crossing));
            assert!((gear.sensor_delta * PHYSICS_DT + 2. * half).abs() < 1e-12);
            assert_eq!(gear.transmit(-1., half, inertia), -1.);
            assert_eq!(gear.sensor_delta, 0.);
            assert!((gear.transmit(1., half, inertia) + crossing).abs() < 1e-12);
            assert_eq!(MeshPlay::default().transmit(-1., 0., inertia), -1.);
            let mut gear = MeshPlay::default();
            assert_eq!(gear.transmit(0.0001, half, inertia), 0.);
            assert!(gear.sensor_delta > 0.);
        }
    }
    #[test]
    fn balance_lqr_mirrors_forward_and_yaw_inputs() {
        let mut m = Engine::new(42, 420., "rmuc2027").unwrap();
        let r = &mut m.robots[0];
        let d = &config().robot_designs["305"];
        r.legs = [0.16; 2];
        r.wheel_angular_velocity = [0.; 4];
        let run = |v, y| {
            let mut c = Controller::default();
            for _ in 0..12 {
                c.step(r, d, v, y, 0.);
            }
            let o = c.step(r, d, v, y, 0.);
            (c.hip, o.pitch, o.turn)
        };
        assert_eq!(run(0., 0.), (0., 0., 0.));
        let a = run(1., 0.);
        let b = run(-1., 0.);
        assert!(a.0.abs() > 0.001 && a.1.abs() > 0.0001);
        assert_eq!((a.0, a.1), (-b.0, -b.1));
        let a = run(0., 0.2);
        let b = run(0., -0.2);
        assert!(a.2 * b.2 < 0. && (a.2 + b.2).abs() < 1e-9);
    }
    #[test]
    fn balance_one_wheel_lost_only_ends_automatic_step() {
        let mut m = Engine::new(42, 420., "rmuc2027").unwrap();
        let r = &mut m.robots[0];
        for model in [305, 2735] {
            let d = &config().robot_designs[&model.to_string()];
            let mut stroke = Stroke::begin(d, 0.5);
            let mut cmd = n(d, "leg_nominal_m");
            r.legs = [cmd; 2];
            r.wheel_loads_n = [100., 0., 0., 0.];
            stroke.advance(&mut cmd, d, r, 0.4, n(d, "leg_nominal_m"));
            assert!(stroke.demand(d, r.mass_kg).is_some());
            let mut stroke = Stroke::step(d, 0.5);
            stroke.advance(&mut cmd, d, r, 0.4, n(d, "leg_nominal_m"));
            assert!(stroke == Stroke::Idle && stroke.demand(d, r.mass_kg).is_none());
        }
    }

    #[test]
    fn balance_gain_schedule_and_load_limits() {
        assert!(height_trim(0.21, [0.16; 2], 200., 2000.).abs() < 1e-9);
        assert!(height_trim(0.21, [0.15; 2], 200., 2000.) > 0.);
        assert!(height_trim(0.21, [0.17; 2], 200., 2000.) < 0.);
        {
            let short = pitch_scale([0.12; 2]);
            let long = pitch_scale([0.35; 2]);
            assert!(short.0 > 0. && short.1 > 0. && long.0 > short.0 && long.1 > short.1);
            assert_eq!(pitch_scale([0.16, 0.24]), pitch_scale([0.24, 0.16]));
        }
        assert_eq!(roll_transfer(0.1, 0., 0.44, [100., 8.]), 8.);
        assert_eq!(roll_transfer(-0.1, 0., 0.44, [4., 100.]), -4.);
        assert_eq!(roll_transfer(0., 0., 0.44, [100.; 2]), 0.);
    }
}
