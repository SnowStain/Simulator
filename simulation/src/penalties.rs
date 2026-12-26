use super::*;

#[cfg(test)]
#[path = "referee_training_tests.rs"]
mod referee_training_tests;

fn n(v: &Value, key: &str) -> f64 {
    v[key].as_f64().unwrap_or(0.0)
}

impl Engine {
    pub(super) fn update_referee_locks(&mut self) {
        let now = self.time();
        for i in 0..self.robots.len() {
            let r = &self.robots[i];
            if self.season == 2027 {
                let r = &mut self.robots[i];
                r.overspeed_locked =
                    r.overspeed_permanent_lock || r.overspeed_lock_until > now + 1e-8;
                r.launcher_fault = false;
                continue;
            }
            let heavy = r.role == "hero";
            let caliber = if heavy { "42mm" } else { "17mm" };
            let speed = if heavy && r.deployed {
                16.5
            } else {
                self.specs[&r.role].projectile_speed
            };
            let limit = n(
                &self.rules["projectiles"][caliber],
                if heavy && r.deployed {
                    "deployed_muzzle_limit_mps"
                } else {
                    "muzzle_limit_mps"
                },
            );
            let fault =
                r.role != "engineer" && self.overspeed_penalty(heavy, speed, limit).is_err();
            let r = &mut self.robots[i];
            r.overspeed_locked = r.overspeed_permanent_lock || r.overspeed_lock_until > now + 1e-8;
            r.launcher_fault = fault;
        }
    }
    /// A muzzle sensor measures launch speed relative to the launcher, not the
    /// projectile's world velocity (which also includes chassis motion).
    pub(super) fn overspeed_penalty(
        &self,
        heavy: bool,
        speed: f64,
        limit: f64,
    ) -> Result<Option<f64>, ()> {
        if !speed.is_finite() || speed <= 0.0 {
            return Err(());
        }
        if speed <= limit {
            return Ok(None);
        }
        if heavy {
            // The absolute 18 m/s boundary takes priority even when deployed.
            if speed > 18.0 {
                return Ok(Some(f64::INFINITY));
            }
            if speed / limit <= 1.1 {
                return Ok(Some(15.0));
            }
            if speed / limit <= 1.2 {
                return Ok(Some(20.0));
            }
            // Table 5-3 leaves the undeployed 14.4..18 interval undefined.
            // Reject unsupported hardware speeds instead of inventing a sanction.
            return Err(());
        }
        let excess = speed - limit;
        Ok(Some(if excess < 5.0 {
            15.0
        } else if excess < 10.0 {
            20.0
        } else {
            f64::INFINITY
        }))
    }
    pub(super) fn record_overspeed(&mut self, i: usize, speed: f64, seconds: f64) {
        let now = self.time();
        let r = &mut self.robots[i];
        if seconds.is_infinite() {
            r.overspeed_permanent_lock = true;
        } else {
            r.overspeed_lock_until = r.overspeed_lock_until.max(now + seconds);
        }
        r.overspeed_locked = true;
        let payload = json!({"robot":r.id,"team":r.team,"speed":speed,
            "permanent":r.overspeed_permanent_lock,"locked_until":r.overspeed_lock_until});
        self.event("overspeed", payload);
    }
    fn penalty_hp(&mut self, i: usize, fraction: f64, floor: f64) {
        let now = self.time();
        let r = &mut self.robots[i];
        if !r.alive || r.role == "aerial" {
            return;
        }
        let taken = (r.max_hp * fraction).round().min((r.hp - floor).max(0.0));
        if taken <= 0.0 {
            return;
        }
        r.hp -= taken;
        r.last_damage_time = now;
        let team = r.team.clone();
        let robot = r.id.clone();
        let hp = r.hp;
        let victim_level = if r.role == "sentry" {
            1
        } else {
            r.level.max(1)
        };
        let opponent = if team == "red" { "blue" } else { "red" };
        let t = self.teams.get_mut(opponent).unwrap();
        t.attack_damage += taken;
        t.score = t.attack_damage;
        // Referee damage bypasses defence/protection. In 2027, table 5-14
        // attributes its damage/death XP to the opponent's living infantry.
        if self.season == 2027 {
            let xp = taken * n(&self.rules["experience"], "robot_damage_xp_per_hp");
            self.award_damage_xp_2027(None, opponent, xp, None);
            if hp <= 0.0 {
                self.award_kill_xp_2027(None, opponent, victim_level, None);
            }
        }
        self.event(
            "penalty_damage",
            json!({"robot":robot,"team":team,"damage":taken,"hp":hp}),
        );
    }
    fn red_card(&mut self, i: usize, reason: &str) {
        if self.robots[i].red_card {
            return;
        }
        self.penalty_hp(i, 1.0, 0.0);
        let now = self.time();
        let r = &mut self.robots[i];
        r.red_card = true;
        r.alive = false;
        r.hp = 0.0;
        r.powered = false;
        r.death_time = now;
        r.support_active = false;
        r.deployed = false;
        r.deploy_at = None;
        r.pending_heal = None;
        r.weak_until = None;
        r.zone_contacts.clear();
        r.last_raw_zones.clear();
        r.invulnerable_until = 0.0;
        r.invulnerable = false;
        let payload =
            json!({"robot":r.id,"team":r.team,"reason":reason,"card_count":r.yellow_cards});
        if self.season == 2027 && r.role == "heavy" {
            // A red card is also a death, even if no projectile hit the heavy (pp.88,125).
            self.heavy_down(i);
            self.release_hands(i);
        }
        self.event("red_card", payload);
    }
    fn yellow_card(&mut self, i: usize, reason: &str) {
        if self.robots[i].red_card {
            return;
        }
        let now = self.time();
        let team = self.robots[i].team.clone();
        let r = &mut self.robots[i];
        let rule = self.rules["penalties"].clone();
        let ratio = if r.yellow_cards > 0
            && now - r.last_yellow_time < n(&rule, "repeat_window_s") - 1e-8
        {
            r.yellow_damage_ratio * 2.0
        } else {
            n(&rule, "offender_hp_ratio")
        };
        r.yellow_cards += 1;
        r.last_yellow_time = now;
        r.yellow_damage_ratio = ratio;
        let count = r.yellow_cards;
        let limit = if rule["yellow_limit"].is_number() {
            n(&rule, "yellow_limit")
        } else if r.role == "engineer" {
            n(&rule, "engineer_yellow_limit")
        } else {
            n(&rule, "other_yellow_limit")
        } as u32;
        let sentry = r.role == "sentry";
        for j in 0..self.robots.len() {
            if self.robots[j].team != team {
                continue;
            }
            let duration = n(
                &rule,
                if i == j {
                    "offender_fpv_s"
                } else {
                    "teammate_fpv_s"
                },
            );
            if i == j && sentry {
                // A sentry has no operator screen: its chassis loses power instead (7.1.2).
                // An existing over-power cutoff runs in parallel (2027, p.124).
                let cutoff = &mut self.robots[j].power_cutoff_until;
                *cutoff = cutoff.max(now + n(&rule, "sentry_chassis_off_s"));
            } else {
                self.robots[j].fpv_blocked_until =
                    self.robots[j].fpv_blocked_until.max(now) + duration;
            }
            self.penalty_hp(
                j,
                if i == j {
                    ratio
                } else {
                    n(&rule, "teammate_hp_ratio")
                },
                1.0,
            );
        }
        self.event("yellow_card", json!({"robot":self.robots[i].id,"team":team,
            "reason":reason,"card_count":count,"hp_ratio":ratio,"fpv_blocked_until":self.robots[i].fpv_blocked_until}));
        if count >= limit {
            self.red_card(i, "yellow_card_limit");
        }
    }
    /// Trusted host commands are separate from every contestant action dictionary.
    pub(super) fn process_referee_commands(&mut self, raw: Option<&Value>) {
        let Some(raw) = raw else { return };
        let Some(commands) = raw
            .as_array()
            .filter(|items| (1..=16).contains(&items.len()))
        else {
            self.event(
                "referee_error",
                json!({"reason":"invalid referee command batch"}),
            );
            return;
        };
        let mut batch = Vec::with_capacity(commands.len());
        for (index, c) in commands.iter().enumerate() {
            match self.referee_decision(c, index + 1 == commands.len()) {
                Ok(decision) => batch.push(decision),
                Err(reason) => {
                    self.event(
                        "referee_error",
                        json!({"reason":reason,"command_index":index}),
                    );
                    return;
                }
            }
        }

        // A card can change the next target's level (damage XP), HP ceiling or
        // eligibility. Check the exact order using the normal card/XP code on
        // disposable state. No physics, devices, radar resets or match finish
        // during this pass. Ordinary matches and card-only ticks skip it.
        if batch.iter().any(|d| d.edit.is_some()) {
            let saved = (
                self.robots.clone(),
                self.teams.clone(),
                self.assemblies.clone(),
            );
            let lengths = (self.events.len(), self.referee_recent_events.len());
            let checked = self.apply_decisions(&batch, true);
            (self.robots, self.teams, self.assemblies) = saved;
            self.events.truncate(lengths.0);
            self.referee_recent_events.truncate(lengths.1);
            if let Err((index, reason)) = checked {
                self.event(
                    "referee_error",
                    json!({"reason":reason,"command_index":index}),
                );
                return;
            }
        }
        self.apply_decisions(&batch, false)
            .expect("validated referee batch");
    }

    fn referee_decision<'a>(&self, c: &'a Value, last: bool) -> Result<Decision<'a>, &'static str> {
        let invalid = "请检查裁判指令的目标和字段";
        let obj = c.as_object().ok_or(invalid)?;
        let kind = c["kind"].as_str().ok_or(invalid)?;
        let reason = match c.get("reason") {
            None => "referee_decision",
            Some(v) => v
                .as_str()
                .filter(|s| s.chars().count() <= 128)
                .ok_or(invalid)?,
        };
        let only = |fields: &[&str]| {
            obj.keys()
                .all(|k| k == "kind" || k == "reason" || fields.contains(&k.as_str()))
        };
        let mut d = Decision {
            kind,
            reason,
            team: "",
            robot: None,
            edit: None,
            fields: &c["values"],
        };
        let team = || {
            c["team"]
                .as_str()
                .filter(|s| matches!(*s, "red" | "blue"))
                .ok_or(invalid)
        };
        let target = || {
            self.robots
                .iter()
                .position(|r| c["robot"] == r.id)
                .ok_or("本局没有这台机器人")
        };
        let values = || {
            c["values"]
                .as_object()
                .filter(|v| !v.is_empty() && v.values().all(|n| !n.is_null()))
                .map(|_| c["values"].clone())
                .ok_or(invalid)
        };
        match kind {
            "yellow" | "red" if only(&["robot"]) => d.robot = Some(target()?),
            "yellow_both" if only(&[]) => {}
            "forfeit" if last && only(&["team"]) => d.team = team()?,
            _ if self.season != 2027 => return Err(invalid),
            "locator_offline" | "locator_online" | "robot_state" => {
                let i = target()?;
                if self.robots[i].role == "aerial" {
                    return Err("请选择地面机器人");
                }
                d.robot = Some(i);
                d.team = match self.robots[i].team.as_str() {
                    "red" => "red",
                    "blue" => "blue",
                    _ => return Err(invalid),
                };
                if kind == "robot_state" && only(&["robot", "values"]) {
                    let edit: RobotEdit = serde_json::from_value(values()?).map_err(|_| invalid)?;
                    if edit.level.is_some() && edit.experience.is_some() {
                        return Err("等级和经验请分开调整");
                    }
                    if (edit.level.is_some() || edit.experience.is_some())
                        && self.robots[i].role != "infantry"
                    {
                        return Err("只有步兵可以调整等级和经验");
                    }
                    if edit.max_hp == Some(0)
                        || edit.buffer_energy_j.is_some_and(|v| {
                            f64::from(v) > n(&self.rules["power"], "buffer_capacity_j")
                        })
                        || [edit.power_cutoff_s, edit.fpv_blocked_s, edit.invulnerable_s]
                            .into_iter()
                            .flatten()
                            .any(|v| f64::from(v) > n(&self.rules["match"], "duration_s"))
                    {
                        return Err("机器人状态超出可调范围");
                    }
                    d.edit = Some(Edit::Robot(edit));
                } else if kind == "robot_state" || !only(&["robot"]) {
                    return Err(invalid);
                }
            }
            "dart_red" | "dart_offline" | "radar_red" | "radar_offline" | "radar_online"
                if only(&["team"]) =>
            {
                d.team = team()?
            }
            "coins" if only(&["team", "set", "delta"]) => {
                d.team = team()?;
                d.edit = Some(match (c.get("set"), c.get("delta")) {
                    (Some(v), None) => Edit::Balance(
                        v.as_u64()
                            .and_then(|n| u16::try_from(n).ok())
                            .ok_or(invalid)?,
                    ),
                    (None, Some(v)) => Edit::Delta(
                        v.as_i64()
                            .filter(|n| *n != 0 && n.unsigned_abs() <= u16::MAX as u64)
                            .ok_or(invalid)?,
                    ),
                    _ => return Err(invalid),
                });
            }
            "team_state" if only(&["team", "values"]) => {
                d.team = team()?;
                let edit: TeamEdit = serde_json::from_value(values()?).map_err(|_| invalid)?;
                if edit
                    .level_cap
                    .is_some_and(|v| v == 0 || v as usize > self.thresholds().len())
                    || edit.energy_units_left.is_some_and(|v| {
                        f64::from(v) > n(&self.rules["assembly"], "units_per_resource_station")
                    })
                    || edit
                        .fortress_ammo
                        .is_some_and(|v| u32::from(v) > self.teams[d.team].fortress_capacity)
                {
                    return Err("请检查队伍等级上限、能量单元和堡垒弹量上限");
                }
                if let Some(units) = edit.energy_units_left {
                    // A unit in transit cannot also appear at the station. A
                    // later failed assembly can return all of its core units.
                    let mut reserved = self.assemblies[d.team].core_units;
                    for r in self.robots.iter().filter(|r| r.team == d.team) {
                        if r.unit_pickup.is_some() {
                            return Err("机械臂正在取放能量单元，请完成后再调库存");
                        }
                        reserved += r.units_on_board();
                    }
                    if units as usize + reserved as usize > resource_2027::seats(d.team).len() {
                        return Err("站内、车载和核心内的能量单元总数超过容量");
                    }
                }
                d.edit = Some(Edit::Team(edit));
            }
            _ => return Err(invalid),
        }
        Ok(d)
    }

    fn apply_decisions(
        &mut self,
        batch: &[Decision],
        preview: bool,
    ) -> Result<(), (usize, &'static str)> {
        for (index, d) in batch.iter().enumerate() {
            let Decision {
                kind,
                reason,
                team,
                robot,
                ref edit,
                ..
            } = *d;
            if let Some(edit) = edit {
                self.adjust_training(d, edit, index, preview)
                    .map_err(|reason| (index, reason))?;
                continue;
            }
            match kind {
                "yellow" => self.yellow_card(robot.unwrap(), reason),
                "red" => self.red_card(robot.unwrap(), reason),
                "yellow_both" => {
                    let now = self.time();
                    for i in 0..self.robots.len() {
                        self.robots[i].fpv_blocked_until =
                            self.robots[i].fpv_blocked_until.max(now)
                                + n(&self.rules["penalties"], "teammate_fpv_s");
                        self.penalty_hp(i, n(&self.rules["penalties"], "teammate_hp_ratio"), 1.0);
                    }
                    self.event("yellow_both", json!({"reason":reason}));
                }
                _ if preview => {}
                "locator_offline" | "locator_online" => {
                    let id = self.robots[robot.unwrap()].id.clone();
                    if kind == "locator_offline" {
                        self.locator_offline.insert(id.clone());
                    } else {
                        self.locator_offline.remove(&id);
                    }
                    self.event(kind, json!({"robot":id,"reason":reason}));
                }
                "dart_offline" | "dart_red" => {
                    self.disable_darts(team);
                    self.event(kind, json!({"team":team,"reason":reason}));
                }
                "radar_red" | "radar_offline" | "radar_online" => {
                    let s = self.radar.get_mut(team).unwrap();
                    if kind == "radar_red" {
                        s.sent_off = true;
                    } else {
                        s.offline = kind == "radar_offline";
                    }
                    self.event(kind, json!({"team":team,"reason":reason}));
                }
                "forfeit" => {
                    let other = if team == "red" { "blue" } else { "red" };
                    let damage = self.bases[team].hp;
                    self.bases.get_mut(team).unwrap().hp = 0.0;
                    let t = self.teams.get_mut(other).unwrap();
                    t.attack_damage += damage;
                    t.score = t.attack_damage;
                    self.event("forfeit", json!({"team":team,"reason":reason}));
                    self.finish(Some(other.into()), "forfeit");
                }
                _ => unreachable!(),
            }
        }
        Ok(())
    }

    fn thresholds(&self) -> &[Value] {
        self.rules["experience"]["thresholds"].as_array().unwrap()
    }

    fn adjust_training(
        &mut self,
        d: &Decision,
        edit: &Edit,
        index: usize,
        preview: bool,
    ) -> Result<(), &'static str> {
        let team = d.team;
        let before = (!preview).then(|| self.training_snapshot(d, edit));
        match edit {
            Edit::Balance(value) => self.teams.get_mut(team).unwrap().resources = f64::from(*value),
            Edit::Delta(delta) => {
                let t = self.teams.get_mut(team).unwrap();
                let balance = t.resources + *delta as f64;
                if !(0.0..=f64::from(u16::MAX)).contains(&balance) {
                    return Err("调整后金币余额须在 0 至 65535 之间");
                }
                t.resources = balance;
            }
            Edit::Team(v) => {
                let t = self.teams.get_mut(team).unwrap();
                if let Some(units) = v.energy_units_left {
                    t.energy_units_left = Some(units.into());
                    if !preview {
                        // Match resource_snapshot and seat_for even on tick 0,
                        // before advance() sets player_field. Keep existing
                        // holes and use fixture order for newly vacant seats.
                        let seats = resource_2027::seats(team);
                        let missing = seats.len() - units as usize;
                        let taken = self.collected.entry(team.into()).or_default();
                        let mut pinned = Vec::new();
                        for c in self.robots.iter().filter(|r| r.team == team).filter_map(|r| r.dual_cargo.as_ref()) {
                            pinned.extend(c.bays.iter().chain(&c.hands).flatten().copied());
                        }
                        if let Some(ids) = self.assemblies[team].core_sources {
                            pinned.extend(ids.into_iter().flatten());
                        }
                        if !pinned.is_empty() { taken.sort_by_key(|id| !pinned.contains(id)); }
                        taken.truncate(missing);
                        for seat in seats {
                            if taken.len() == missing {
                                break;
                            }
                            if !taken.contains(&seat.instance) {
                                taken.push(seat.instance);
                            }
                        }
                    }
                }
                if let Some(ammo) = v.fortress_ammo {
                    t.fortress_ammo = ammo.into();
                }
                if let Some(cap) = v.level_cap {
                    t.level_cap = cap.into();
                    let ceiling = self.thresholds()[cap as usize - 1].as_f64().unwrap();
                    for i in 0..self.robots.len() {
                        let r = &self.robots[i];
                        if r.team == team && r.role == "infantry" && r.experience > ceiling {
                            self.set_infantry_xp(i, ceiling);
                        }
                    }
                }
            }
            Edit::Robot(v) => self.adjust_ground_robot(d.robot.unwrap(), v, preview)?,
        }
        if let Some(mut before) = before {
            // Keep even no-op requests auditable, without repeating the entire
            // robot state for each field in the host's rolling decision log.
            let mut after = self.training_snapshot(d, edit);
            before.as_object_mut().unwrap().retain(|key, old| {
                key == "resources" || d.fields.get(key).is_some() || *old != after[key]
            });
            after
                .as_object_mut()
                .unwrap()
                .retain(|key, _| before.get(key).is_some());
            let mut data = json!({"kind":d.kind, "command_index":index, "team":team, "reason":d.reason,
                "before":before, "after":after});
            if let Some(i) = d.robot {
                data["robot"] = json!(self.robots[i].id);
            }
            self.event("referee_adjustment", data);
        }
        Ok(())
    }

    // Training sets absolute XP. Never award damage XP or consume rune bonus XP.
    fn set_infantry_xp(&mut self, i: usize, xp: f64) {
        let level = self
            .thresholds()
            .iter()
            .take_while(|v| v.as_f64().unwrap() <= xp)
            .count() as u32;
        let r = &mut self.robots[i];
        r.experience = xp;
        if r.level != level {
            r.level = level;
            self.apply_performance_2027(i, true);
        }
    }

    fn adjust_ground_robot(
        &mut self,
        i: usize,
        v: &RobotEdit,
        preview: bool,
    ) -> Result<(), &'static str> {
        let r = &self.robots[i];
        if r.red_card {
            return Err("机器人已被罚下，无法调整状态或复活");
        }
        let cap = self.teams[&r.team].level_cap as usize;
        if let Some(level) = v.level {
            if level == 0 || level as usize > cap {
                return Err("等级须在 1 级和当前队伍等级上限之间");
            }
            self.set_infantry_xp(i, self.thresholds()[level as usize - 1].as_f64().unwrap());
        } else if let Some(xp) = v.experience {
            if f64::from(xp) > self.thresholds()[cap - 1].as_f64().unwrap() {
                return Err("经验超出当前队伍等级上限");
            }
            self.set_infantry_xp(i, xp.into());
        }

        // Apply explicit overrides after level-derived stats. A later natural
        // level/assembly stage change again uses the normal performance table.
        let r = &mut self.robots[i];
        if let Some(max_hp) = v.max_hp {
            r.max_hp = max_hp.into();
            r.hp = r.hp.min(r.max_hp);
        }
        if v.hp.is_some_and(|hp| f64::from(hp) > r.max_hp) {
            return Err("当前血量超过血量上限");
        }
        let alive = v.hp.map_or(r.alive, |hp| hp > 0);
        if !alive
            && (v.weak.is_some()
                || v.heat.is_some()
                || v.buffer_energy_j.is_some()
                || v.invulnerable_s.is_some())
        {
            return Err("请在机器人存活时调整热量、缓冲能量、虚弱或无敌状态");
        }
        if let Some(hp) = v.hp {
            // Only HP/alive affect subsequent validation and card XP. The real
            // transition also resets radar streaks and pending recovery state.
            if preview {
                r.alive = alive;
            } else if r.alive && !alive {
                r.hp = 0.0;
                r.weak = false;
                r.invulnerable_until = 0.0;
                r.invulnerable = false;
                r.shield = 0.0;
                r.overheated = r.heat_permanent_lock;
                self.ground_death_2027(i);
                if self.robots[i].role == "heavy" {
                    self.heavy_down(i);
                }
            } else if !r.alive && alive {
                self.respawn_2027(i, false);
            }
            self.robots[i].hp = hp.into();
        }
        let now = self.time();
        let r = &mut self.robots[i];
        if let Some(ammo) = v.ammo {
            r.ammo = ammo.into();
        }
        if let Some(max_heat) = v.max_heat {
            r.max_heat = max_heat.into();
        }
        if let Some(rate) = v.cooling_rate {
            r.cooling_rate = rate.into();
        }
        if let Some(heat) = v.heat {
            r.heat = heat.into();
        }
        if v.heat.is_some() || v.max_heat.is_some() {
            // §5.1.3 figure 5-1. A temporary lock releases only at zero.
            let extra = if r.role == "heavy" {
                "permanent_extra_42"
            } else {
                "permanent_extra_17"
            };
            r.heat_permanent_lock |= r.heat >= r.max_heat + n(&self.rules["heat"], extra);
            r.overheated =
                r.heat_permanent_lock || r.heat > r.max_heat || (r.overheated && r.heat > 0.0);
        }
        if let Some(energy) = v.buffer_energy_j {
            r.buffer_energy_j = energy.into();
        }
        if let Some(weak) = v.weak {
            r.weak = weak;
            // A deliberate training toggle must survive base/supply contact.
            // Death, respawn or an explicit release ends this override.
            r.weak_until = weak.then_some(self.duration);
        }
        if let Some(seconds) = v.fpv_blocked_s {
            r.fpv_blocked_until = now + f64::from(seconds);
        }
        if let Some(seconds) = v.power_cutoff_s {
            r.power_cutoff_until = now + f64::from(seconds);
        }
        if let Some(seconds) = v.invulnerable_s {
            r.invulnerable_until = now + f64::from(seconds);
            self.robots[i].invulnerable = self.robot_invulnerable_2027(i);
        }
        Ok(())
    }

    // The audit event belongs to the local match frame and replay. It is not
    // part of either team's referee telemetry. Values precede ordinary tick
    // settlement (income, purchases, cooling, charging and card contact).
    fn training_snapshot(&self, d: &Decision, edit: &Edit) -> Value {
        let team = &self.teams[d.team];
        match edit {
            Edit::Balance(_) | Edit::Delta(_) => json!({"resources":team.resources}),
            Edit::Team(v) => {
                let mut snapshot = json!({"level_cap":team.level_cap, "energy_units_left":team.energy_units_left,
                    "fortress_ammo":team.fortress_ammo, "fortress_capacity":team.fortress_capacity});
                if v.level_cap.is_some() {
                    snapshot["infantry"] = self.robots.iter().filter(|r| r.team == d.team && r.role == "infantry")
                        .map(|r| json!({"robot":r.id,"level":r.level,"experience":r.experience,
                            "hp":r.hp,"max_hp":r.max_hp,"max_heat":r.max_heat,"cooling_rate":r.cooling_rate,
                            "power_limit":r.power_limit})).collect();
                }
                snapshot
            }
            Edit::Robot(_) => {
                let r = &self.robots[d.robot.unwrap()];
                let remaining = |until: f64| (until - self.time()).max(0.0);
                json!({"hp":r.hp,"max_hp":r.max_hp,"alive":r.alive,"ammo":r.ammo,
                    "level":r.level,"experience":r.experience,"power_limit":r.power_limit,
                    "heat":r.heat,"max_heat":r.max_heat,"cooling_rate":r.cooling_rate,
                    "overheated":r.overheated,"heat_permanent_lock":r.heat_permanent_lock,
                    "buffer_energy_j":r.buffer_energy_j,"weak":r.weak,
                    "fpv_blocked_s":remaining(r.fpv_blocked_until),
                    "power_cutoff_s":remaining(r.power_cutoff_until),
                    "invulnerable_s":remaining(r.invulnerable_until),
                    "respawn_progress":r.respawn_progress,"respawn_required":r.respawn_required})
            }
        }
    }
}

struct Decision<'a> {
    kind: &'a str,
    reason: &'a str,
    team: &'a str,
    robot: Option<usize>,
    edit: Option<Edit>,
    fields: &'a Value,
}

// u16 is a simulator editing limit. No serial protocol is parsed or emitted.
enum Edit {
    Balance(u16),
    Delta(i64),
    Team(TeamEdit),
    Robot(RobotEdit),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TeamEdit {
    level_cap: Option<u16>,
    energy_units_left: Option<u16>,
    fortress_ammo: Option<u16>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RobotEdit {
    hp: Option<u16>,
    max_hp: Option<u16>,
    level: Option<u16>,
    experience: Option<u16>,
    ammo: Option<u16>,
    heat: Option<u16>,
    max_heat: Option<u16>,
    cooling_rate: Option<u16>,
    buffer_energy_j: Option<u16>,
    weak: Option<bool>,
    fpv_blocked_s: Option<u16>,
    power_cutoff_s: Option<u16>,
    invulnerable_s: Option<u16>,
}
