use super::*;

/// Each slot stores its original dispenser instance. The in-flight pickup
/// belongs to the dispenser until withdrawal completes.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct DualCargo {
    pub bays: [Option<u32>; 2],
    pub hands: [Option<u32>; 2],
    #[serde(default)]
    pub extension: f64,
}

impl DualCargo {
    pub fn next_arm(&self) -> Option<usize> {
        let first = self.bays.iter().flatten().count() % 2;
        [first, 1 - first].into_iter().find(|&i| self.hands[i].is_none())
    }

    pub fn restow(&mut self) {
        for i in 0..2 {
            if self.hands[i].is_some() {
                if let Some(slot) = [i, 1 - i].into_iter().find(|&j| self.bays[j].is_none()) {
                    self.bays[slot] = self.hands[i].take();
                }
            }
        }
    }

    pub fn unload(&mut self, paired: bool) {
        for i in 0..if paired { 2 } else { 1 } {
            if self.hands[i].is_none() {
                if let Some(slot) = [i, 1 - i].into_iter().find(|&j| self.bays[j].is_some()) {
                    self.hands[i] = self.bays[slot].take();
                }
            }
        }
    }
}

impl Robot {
    pub(super) fn sync_bays(&mut self) {
        if let Some(cargo) = &self.dual_cargo {
            self.carried_units = cargo.bays.iter().flatten().count() as u32;
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PickupState {
    #[serde(skip)]
    pub instance: Option<u32>,
    #[serde(skip)]
    pub withdrawn: bool,
    pub stage: String,
    pub elapsed: f64,
    pub phase_elapsed: f64,
    pub progress: f64,
    pub point: [f64; 3],
    pub direction: [f64; 3],
    pub held: bool,
    #[serde(default)]
    pub arm: u32,
    /// Seconds since the current stage last made progress. The arm clamps every joint to its
    /// travel limit, so a unit outside the workspace would otherwise sit at "approaching" forever.
    #[serde(default)]
    pub stall: f64,
    /// The clamped unit was taken out of the robot's own storage bay for an assembly (the unload
    /// pre-stage) and is still counted by `carried_units`. Without this flag the bay count would drop
    /// the moment the jaws close, and a strategy that only reads `carried_units` would think it had
    /// run out of ore in the middle of an attempt and drive back to the dispenser.
    #[serde(default)]
    pub from_bay: bool,
}

impl PickupState {
    pub(super) fn tool_point(&self, unit:&resource_2027::Unit, r:&Robot, arm:&Value, player_lift:bool) -> [f64;3] {
        let mut at=unit.centre();
        if self.stage=="lifting" {
            at=unit.exit();
            if self.withdrawn {
                at[2] += if player_lift { unit.lift_stroke(r,arm,self.direction) } else { 0.18 };
            }
        }
        at
    }
}

/// A grab that cannot reach its target must fail instead of hanging: the pilot would hold the key
/// and watch 0 % until they leave the resource zone. The arm now runs at half rate, so a legitimate
/// grab that starts with the arm stowed and the chassis turned away needs about twice the old
/// window; eight seconds still fails an unreachable unit long before a pilot would give up.
const PICKUP_STALL_S: f64 = 8.0;

impl Engine {
    pub(super) fn release_source(&mut self, team: &str, id: u32) {
        let Some(taken) = self.collected.get_mut(team) else { return };
        if let Some(at) = taken.iter().position(|&v| v == id) {
            taken.remove(at);
            if let Some(left) = self.teams.get_mut(team).unwrap().energy_units_left.as_mut() {
                *left += 1;
            }
        }
    }

    pub(super) fn release_hands(&mut self, i: usize) {
        let Some(cargo) = &mut self.robots[i].dual_cargo else { return };
        let held = std::mem::take(&mut cargo.hands);
        let team = self.robots[i].team.clone();
        for id in held.into_iter().flatten() {
            self.release_source(&team, id);
            self.event("unit_returned", json!({"robot":self.robots[i].id,"instance":id,"reason":"disabled"}));
        }
    }

    pub(super) fn request_pickup(&mut self, i: usize, rpc: &Value) {
        let (team, id) = {
            let r = &self.robots[i];
            (r.team.clone(), r.id.clone())
        };
        let (
            arm_count,
            bays,
            carrying,
            holding,
            borrowed,
            pickup_arm,
            on_board,
            capacity,
            alive,
            weak,
            red_card,
        ) = {
            let r = &self.robots[i];
            (
                r.arm_count,
                r.carried_units,
                r.dual_cargo.is_none() && r.gripper_unit(),
                r.unit_pickup.is_some(),
                r.gripper_borrowed(),
                r.unit_pickup.as_ref().map(|s| s.arm),
                r.units_on_board(),
                r.unit_capacity(),
                r.alive,
                r.weak,
                r.red_card,
            )
        };
        if arm_count == 0 {
            return;
        }
        let mut default_arm = if arm_count == 2 { bays % 2 } else { 0 };
        if self.robots[i].dual_cargo.is_some() {
            if self.assembly_active_for(&team) || self.robots[i].launcher == "installing" { return; }
            if let Some(source) = rpc["return_unit"].as_u64().and_then(|n| u32::try_from(n).ok()) {
                // The instance is the receipt. Repeated network inputs cannot release another unit.
                if alive && !weak && !red_card && !holding && self.raw_zone(i, "resource", Some(&team)) {
                    let cargo = self.robots[i].dual_cargo.as_mut().unwrap();
                    if let Some(slot) = cargo.hands.iter_mut().chain(&mut cargo.bays).find(|v| **v == Some(source)) {
                        *slot = None;
                        // A bay return can free storage while both grippers are full.
                        // Restow the matching hand before advertising the next pickup.
                        if cargo.hands.iter().all(Option::is_some) { cargo.restow(); }
                        self.robots[i].sync_bays();
                        self.release_source(&team, source);
                        self.event("unit_returned", json!({"robot":id,"instance":source,"reason":"station"}));
                    }
                }
                return;
            }
            if rpc["pick_unit"].as_bool() == Some(true) {
                default_arm = pickup_arm.unwrap_or_else(|| self.free_pickup_arm(&self.robots[i]));
            }
        }
        let arm = rpc["pickup_arm"].as_u64().and_then(|n| u32::try_from(n).ok()).unwrap_or(default_arm);
        // A unit the jaws borrowed out of a bay for an assembly is cargo the robot can put back
        // where it came from, as long as no attempt is using it.
        let restow = borrowed && !self.assembly_active_for(&team);
        let requested = rpc["pick_unit"].as_bool() == Some(true)
            && arm<arm_count
            && self.robots[i].dual_cargo.as_ref().is_none_or(|c| c.hands[arm as usize].is_none())
            && !rpc[if arm==0 {"arm"}else{"arm2"}].is_object()
            && (arm==1 || rpc.get("rescue").is_none());
        let eligible = requested
            && alive
            && !weak
            && !red_card
            && (restow || pickup_arm.map(|a|a==arm).unwrap_or(true))
            && on_board < capacity
            && self.teams[&team].energy_units_left.map(|left| left > 0).unwrap_or(true)
            && self.raw_zone(i, "resource", Some(&team));
        if !eligible {
            // A unit already clamped in the gripper is cargo, not a grab in progress: releasing the
            // key (or backing away) must not throw the third unit away.
            if !carrying && self.robots[i].unit_pickup.take().is_some() {
                self.event("unit_pickup_cancelled", json!({"robot":id}));
            }
            return;
        }
        if holding {
            // A unit already clamped in the gripper rides there until it is inserted or the robot
            // dies; asking again must not restart the sequence. The one exception is a borrowed bay
            // unit: it goes back into that bay (`carried_units` never stopped counting it), so a
            // pilot or a strategy that drove back to the dispenser can keep mining instead of
            // holding a key the engine silently ignores.
            if restow {
                self.robots[i].unit_pickup = None;
                self.event("unit_pickup_restowed", json!({"robot":id}));
            } else {
                return;
            }
        }
        // A card lineup may contain multiple engineers. The physical dispenser
        // presents one unit at a time, so only one arm can claim that unit.
        if self.robots.iter().enumerate().any(|(j, other)| {
            j != i && other.team == team && other.unit_pickup.is_some()
        }) {
            return;
        }
        let station = self.arena.field_geometry["fixtures"]
            .as_array()
            .and_then(|f| {
                f.iter()
                    .find(|f| f["kind"] == "resource" && f["team"].as_str() == Some(&team))
            });
        let Some(station) = station else {
            return;
        };
        let point = &station["pick_point"];
        let (Some(x), Some(y)) = (point[0].as_f64(), point[1].as_f64()) else {
            return;
        };
        let seat=self.seat_for(&self.robots[i],arm);
        if self.player_field && seat.is_none(){return;}
        self.robots[i].unit_pickup = Some(PickupState {
            instance:seat.map(|s|s.instance),withdrawn:false,
            stage: "approaching".into(),
            elapsed: 0.0,
            phase_elapsed: 0.0,
            progress: 0.0,
            point:seat.map(|s|s.centre()).unwrap_or_else(||[
                x,
                y,
                height_at(&self.arena, x, y) + point[2].as_f64().unwrap_or(0.6),
            ]),
            direction: std::array::from_fn(|k| station["pick_dir"][k].as_f64().unwrap_or(0.0)),
            held: false,
            arm,
            stall: 0.0,
            from_bay: false,
        });
        self.event("unit_pickup_started", json!({"robot":self.robots[i].id}));
    }

    pub(super) fn advance_fold(&mut self) {
        for i in 0..self.robots.len() {
            let r = &self.robots[i];
            let Some(cargo) = &r.dual_cargo else { continue };
            let assembly = (r.arm_mode == "assembly" || r.arm2_mode == "assembly")
                && self.assembly_active_for(&r.team);
            // Wait for a stable initial stop. Keep the arms out during the
            // short transfers between the two working positions on the card.
            let active = r.alive && (r.unit_pickup.is_some()
                || assembly && (cargo.extension > 0. || !self.assembly_motion_blocked(i)));
            let cargo = self.robots[i].dual_cargo.as_mut().unwrap();
            // The measured deploy clip moves the spine from 0.66 to 1.96 s.
            cargo.extension = (cargo.extension + (if active { DT } else { -DT }) / (1.96 - 0.66)).clamp(0., 1.);
        }
    }

    pub(super) fn advance_pickups(&mut self) {
        for i in 0..self.robots.len() {
            let r = &self.robots[i];
            if r.unit_pickup.is_none() {
                continue;
            }
            // A unit in the gripper is carried across the field to the assembly plinth, so leaving
            // the resource zone must not cancel it; losing the chassis still does.
            let carrying = r.dual_cargo.is_none() && r.gripper_unit();
            if !r.alive || r.weak || r.red_card || (!carrying && !self.raw_zone(i, "resource", Some(&r.team))) {
                self.robots[i].unit_pickup = None;
                self.event("unit_pickup_cancelled", json!({"robot":self.robots[i].id}));
                continue;
            }
            if carrying {
                continue;
            }
            let selected=r.unit_pickup.as_ref().unwrap().arm;
            let arm = self.physics.as_ref().unwrap().design(i)[if selected==0 {"arm"}else{"arm2"}].clone();
            let stowed = physics::arm_stowed(&arm);
            let state = r.unit_pickup.as_ref().unwrap();
            let seat=state.instance.and_then(|id|resource_2027::seats(&r.team).iter().find(|u|u.instance==id));
            let target = if let Some(unit)=seat {
                state.tool_point(unit,r,&arm,self.player_pickup_lift)
            } else if state.stage == "lifting" {
                [state.point[0], state.point[1], state.point[2] + 0.18]
            } else {
                state.point
            };
            let r = &mut self.robots[i];
            let state = r.unit_pickup.as_mut().unwrap();
            state.elapsed += DT;
            let tip=if selected==0 {r.arm_tip}else{r.arm2_tip};
            let joints=if selected==0 {r.arm_joints}else{r.arm2_joints};
            let error = tip
                .iter()
                .zip(target)
                .map(|(a, b)| (a - b).powi(2))
                .sum::<f64>()
                .sqrt();
            if seat.is_some() && state.stage=="lifting" && !state.withdrawn && error<0.045 {
                state.withdrawn=true;
                state.phase_elapsed=0.;
                state.stall=0.;
                continue;
            }
            let ready = match state.stage.as_str() {
                "approaching" => error < 0.045 && joints[6] > 0.8,
                "gripping" => error < 0.045 && joints[6] < 0.2,
                "lifting" => error < 0.05,
                "stowing" => joints
                    .iter()
                    .zip(stowed)
                    .enumerate()
                    .all(|(k, (a, b))| (a - b).abs() < if k == 1 || k == 2 { 0.025 } else { 0.08 }),
                _ => false,
            };
            state.phase_elapsed = if ready { state.phase_elapsed + DT } else { 0.0 };
            state.stall = if ready { 0.0 } else { state.stall + DT };
            let stalled = state.stall > PICKUP_STALL_S;
            // A stage is held for the longer of its own dwell and the time the joints need, and the
            // joints now run at half rate for a grab: these dwells are doubled with them, so a stage
            // that used to be gated by the dwell is twice as long as well instead of only its
            // joint-limited part.
            let (index, duration, next) = match state.stage.as_str() {
                "approaching" => (0, 0.4, "gripping"),
                "gripping" => (1, 0.7, "lifting"),
                "lifting" => (2, 0.6, "stowing"),
                _ => (3, 0.8, "complete"),
            };
            state.progress = (index as f64 + (state.phase_elapsed / duration).min(1.0)) / 4.0;
            if stalled {
                // The unit is outside the arm's workspace (too far, wrong side, or the chassis is
                // misaligned): stop pretending a grab is in progress and let the cockpit say why.
                let id = r.id.clone();
                r.unit_pickup = None;
                self.event("unit_pickup_cancelled", json!({"robot":id,"reason":"unreachable"}));
                continue;
            }
            if state.phase_elapsed + 1e-8 < duration {
                continue;
            }
            // Both storage bays fill first; the third unit the heavy robot is allowed to take stays
            // clamped in the gripper, ready to be pushed into a core or carried to another one.
            let next = if next == "stowing" && r.carried_units >= 2 {
                "carrying"
            } else {
                next
            };
            if matches!(next, "complete" | "carrying") && r.dual_cargo.is_some() {
                // Non-STEP arenas still have six real IDs, but use the old fixture for approach.
                let taken = self.collected.entry(r.team.clone()).or_default();
                let source = state.instance.or_else(|| resource_2027::seats(&r.team).iter()
                    .find(|u| !taken.contains(&u.instance)).map(|u| u.instance));
                let left = self.teams.get_mut(&r.team).unwrap().energy_units_left.as_mut().unwrap();
                let Some(source) = source.filter(|id| !taken.contains(id) && *left > 0) else {
                    r.unit_pickup = None;
                    continue;
                };
                let hand = selected as usize;
                let cargo = r.dual_cargo.as_mut().unwrap();
                let bay = [hand, 1 - hand].into_iter().find(|&j| cargo.bays[j].is_none());
                if let Some(slot) = bay {
                    cargo.bays[slot] = Some(source);
                } else {
                    debug_assert!(cargo.hands[hand].is_none());
                    cargo.hands[hand] = Some(source);
                }
                taken.push(source);
                *left -= 1;
                r.unit_pickup = None;
                r.sync_bays();
                let event = json!({"robot":r.id, "amount":1, "instance":source, "arm":hand, "bay":bay,
                    "gripper":bay.is_none(), "total":r.units_on_board()});
                self.event("unit_pickup", event);
                continue;
            }
            if matches!(next,"complete"|"carrying") {
                if let Some(id)=state.instance { self.collected.entry(r.team.clone()).or_default().push(id); }
            }
            if next == "complete" {
                r.carried_units += 1;
                r.unit_pickup = None;
                let team = r.team.clone();
                if let Some(left) = self.teams.get_mut(&team).unwrap().energy_units_left.as_mut() {
                    *left = left.saturating_sub(1);
                }
                self.event("unit_pickup", json!({"robot":self.robots[i].id,"amount":1}));
            } else if next == "carrying" {
                let team = r.team.clone();
                let state = r.unit_pickup.as_mut().unwrap();
                state.stage = "carrying".into();
                state.held = true;
                state.phase_elapsed = 0.0;
                state.progress = 1.0;
                if let Some(left) = self.teams.get_mut(&team).unwrap().energy_units_left.as_mut() {
                    *left = left.saturating_sub(1);
                }
                self.event("unit_pickup", json!({"robot":self.robots[i].id,"amount":1,"gripper":true}));
            } else {
                state.stage = next.into();
                state.phase_elapsed = 0.0;
                if next == "lifting" {
                    state.held = true;
                }
            }
        }
    }
}
