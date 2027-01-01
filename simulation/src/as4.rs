//! Local AS-4 interlocks. Each Robot owns its channels and its own departure/arrival queue.
//! No controller, host, or replay client assigns physical deck times.
use super::*;

impl Drone {
    pub(crate) fn wants_open(&self) -> bool {
        self.state == "flying" || matches!(self.mission, Mission::Dispatch { .. } | Mission::Queued { .. })
            || (self.state == "docked" && (self.lift_drop_m < AS4_STROKE - 1e-8 || self.grip < 1.))
    }

    pub(crate) fn spread(&self) -> f64 {
        let u = (self.deck_time / 1.8).clamp(0.,1.);
        u*u*(3.-2.*u)
    }

    pub(crate) fn move_rail(&mut self, now: f64, enabled: bool) {
        let smooth = |v:f64| {let t=v.clamp(0.,1.); t*t*(3.-2.*t)};
        if let Some(start) = self.released_at {
            // Empty carriage decelerates at 26 m/s², then the winch resets the receiving surface.
            let t = (now-start).clamp(0.,0.05);
            self.lift_drop_m = -(1.3*t-13.*t*t)*(1.-smooth((now-start-0.25)/0.9));
            if now-start >= 1.15 { self.released_at=None; }
        } else if self.state == "docked" && enabled {
            if let Some(start) = self.captured_at {
                self.grip = 0.5 + 0.5*smooth((now-start)/0.35);
                self.lift_drop_m = AS4_STROKE*smooth((now-start-0.42)/0.7);
                if now-start >= 1.12 { self.captured_at=None; }
            } else if let Mission::Dispatch { until, .. } = &self.mission {
                let left = until-now;
                self.grip = smooth((left-1.)/0.35);
                // Equivalent preloaded linear springs, a(s)=a0-k*s. End speed follows
                // from work on the supported mass over the entire inclined stroke.
                let a0 = 17.5;
                let k = 2.*(a0*AS4_STROKE - 0.5*1.3*1.3)/AS4_STROKE.powi(2);
                let phase = ((1.-k*AS4_STROKE/a0).acos()-k.sqrt()*left.max(0.)).max(0.);
                if self.deck_time >= 2.82 {
                    self.lift_drop_m = (AS4_STROKE-a0/k*(1.-phase.cos())).max(0.);
                }
            } else if self.launch_until == 0. {
                self.lift_drop_m = (self.lift_drop_m + crate::physics::PHYSICS_DT*0.14).min(AS4_STROKE);
                self.grip = (self.grip + crate::physics::PHYSICS_DT*3.).min(1.);
            }
        }
    }

    pub(crate) fn capture_as4(&mut self, now: f64) {
        let h = self.approach.take().unwrap();
        self.captured_at = Some(now);
        self.grip = 0.5;
        self.charge_until = now + 1.12 + h.charge_s;
        self.state = "docked".into();
        self.land_at = 0.;
        self.launch_until = 0.;
        self.recover_until = 0.;
        self.escape = None;
        self.motor_thrust = 0.;
        self.commanded_accel = [0.; 3];
        self.power_w = 0.;
    }

}

impl Robot {
    pub(super) fn arbitrate_bays(&mut self, now: f64, delay: f64, flight: &Value) {
        let r = self;
        // Reserve one final descent at a time, including a simultaneous recall.
        // A late arrival holds the next aircraft above its own descent path.
        let mut inbound = [0usize; 4];
        let mut count = 0;
        for (k, d) in r.drones.iter().enumerate() {
            if d.approach.is_some() {
                inbound[count] = k;
                count += 1;
            }
        }
        inbound[..count].sort_by(|&a, &b| r.drones[a].land_at.total_cmp(&r.drones[b].land_at));
        let mut available = 0_f64;
        for &k in &inbound[..count] {
            let d = &mut r.drones[k];
            let h = d.approach.as_mut().unwrap();
            let hold = (available - h.descend).max(0.);
            h.align += hold;
            h.descend += hold;
            d.land_at += hold;
            available = d.land_at.max(now + DT);
        }

        // A batch starts only after the previous climb has actually cleared
        // the deck. Give arrivals priority over a new dispatch and climb.
        let clear_by = now + delay + n(flight, "launch_s");
        if r.drones.iter().any(|d| {
            (d.state == "docked" && (matches!(d.mission, Mission::Dispatch { .. }) || d.captured_at.is_some()))
                || (d.state == "flying" && (active_until(d.launch_until, now)
                    || d.blocks_launch(clear_by)
                    || ((d.x - r.x).hypot(d.y - r.y) < 0.34 && d.z >= r.z)))
        }) {
            return;
        }
        // Batch commands from the same tick. Each occupied bay retains its own interlock.
        let batch = r.drones.iter().filter_map(|d| match d.mission {
            Mission::Queued { since, .. } => Some(since), _ => None,
        }).min();
        for d in &mut r.drones {
            if let Mission::Queued { since, order } = &mut d.mission {
                if Some(*since) == batch {
                    d.mission = Mission::Dispatch { until: now + delay, order: order.take() };
                }
            }
        }
    }
}
