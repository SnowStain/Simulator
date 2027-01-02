//! RMUC 2027 §5.7.2. Only the host can put one-shot orders on this channel.
//! A policy's per-slot RPC and the existing debug pilot remain autonomous inputs.
use super::*;

fn valid_task(value: &Value) -> bool {
    matches!(value.as_str(), Some("attack" | "scout" | "intercept" | "dock"))
}

fn order_kind(action: &Value) -> Option<&str> {
    let obj = action.as_object()?;
    if obj.contains_key("posture") {
        return (obj.keys().all(|k| matches!(k.as_str(), "posture" | "posture_enhanced"))
            && action["posture"].as_str().is_some_and(|p| POSTURES.contains(&p))
            && obj.get("posture_enhanced").map_or(true, Value::is_boolean))
            .then_some("posture");
    }
    if obj.len() != 1 {
        return None;
    }
    let (kind, value) = obj.iter().next()?;
    let valid = match kind.as_str() {
        "dart_open" | "dart_switch" | "radar_wave" => value.is_string(),
        "dart_fire" => value == true,
        "tactic" => matches!(value.as_str(), Some("auto" | "guard" | "push" | "pincer")),
        "drone_mode" => valid_task(value),
        "drone_order" => value.as_object().is_some_and(|o| o.len() == 2
            && matches!(value["index"].as_u64(), Some(1..=4)) && valid_task(&value["mode"])),
        "marker" => value.as_array().is_some_and(|p| p.len() == 2 && p.iter().all(Value::is_number)),
        "buy_ammo" => value.as_object().is_some_and(|o| {
            o.len() == 2 && value["amount"].is_u64() && value["remote"].is_boolean()
        }),
        "revive" | "confirm_revive" | "remote_heal" => value == true,
        _ => false,
    };
    valid.then_some(kind.as_str())
}

impl Engine {
    /// Host initialization only, before the first frame or a training scenario.
    pub fn configure_sentries_2027(&mut self, modes: Option<&Value>, confirmation: Option<&Value>) -> Result<(), String> {
        if self.tick != 0 || self.status != "ready" {
            return Err("哨兵控制方式仅能在赛前选择".into());
        }
        for (settings, is_mode) in [(modes, true), (confirmation, false)] {
            if let Some(settings) = settings.filter(|v| !v.is_null()) {
                let entries = settings.as_object().ok_or("哨兵设置须按队伍指定")?;
                if self.season != 2027 && !entries.is_empty() {
                    return Err("哨兵指挥仅适用于 2027 赛季".into());
                }
                for (team, value) in entries {
                    if !matches!(team.as_str(), "red" | "blue")
                        || (is_mode && !matches!(value.as_str(), Some("automatic" | "semi_automatic")))
                        || (!is_mode && !value.is_boolean())
                    {
                        return Err("哨兵队伍、控制方式或复活设置无效".into());
                    }
                }
            }
        }
        if self.court.name == crate::RMUL_MAP {
            for team in ["red", "blue"] {
                if modes.is_some_and(|m| m[team] == "semi_automatic")
                    || confirmation.is_some_and(|c| c[team] == true) {
                    return Err("RMUL 哨兵必须全自动运行".into());
                }
            }
            return Ok(());
        }
        if self.season != 2027 {
            return Ok(());
        }
        for i in 0..self.robots.len() {
            let r = &mut self.robots[i];
            if r.role != "sentry" {
                continue;
            }
            r.sentry_mode = modes.and_then(|v| v[&r.team].as_str()).unwrap_or("automatic").into();
            r.sentry_manual_confirmation = confirmation.and_then(|v| v[&r.team].as_bool()).unwrap_or(false);
            self.apply_performance_2027(i, false);
            self.robots[i].power_limit = self.power_limit_2027(i);
        }
        Ok(())
    }

    pub(super) fn commander_orders_2027(&mut self, orders: &[Value], actions: &mut [Action]) {
        for order in orders {
            let Some(id) = order["request_id"].as_str() else { continue };
            if id.is_empty() || id.len() > 64 || !self.commander_requests.insert(id.to_owned()) {
                continue;
            }
            let team = order["team"].as_str().unwrap_or("");
            let slot = order["slot"].as_u64();
            let idx = self.robots.iter().position(|r| r.team == team && Some(r.slot as u64) == slot);
            let action = &order["action"];
            let kind = order_kind(action);
            let pilot = if order["ai_hangar"] == true { self.ai_difficulty(team) } else { None };
            let mut receipt = json!({"request_id":id, "team":team, "robot":idx.map(|i| &self.robots[i].id),
                "kind":kind, "fee":0, "cost":0});
            let result = match (idx, kind) {
                (Some(i), Some("tactic")) if !self.is_rmul() && self.robots[i].role == "aerial" && !self.robots[i].red_card => {
                    receipt["mode"] = action["tactic"].clone();
                    self.uc_tactics.insert(team.into(), action["tactic"].as_str().unwrap().into());
                    Ok((0.,0.))
                }
                (_, Some("tactic")) => Err("仅在场的 UC 指挥手可下发地面战术".into()),
                (Some(i), Some("drone_mode" | "drone_order")) if self.robots[i].role == "aerial" => {
                    let individual = &action["drone_order"];
                    let mode = action["drone_mode"].as_str().unwrap_or_else(|| individual["mode"].as_str().unwrap());
                    let index = individual["index"].as_u64();
                    receipt["index"] = json!(index);
                    receipt["mode"] = json!(mode);
                    self.assign_flight(i,index,mode,pilot).map(|()| (0.,0.))
                }
                (_, Some("drone_mode" | "drone_order")) => Err("该编号未部署无人机库".into()),
                (_, Some(k @ ("dart_open" | "dart_switch" | "dart_fire"))) if slot == Some(8) => {
                    receipt["robot"] = Value::Null;
                    self.dart_order_with_pilot(team,k,&action[k],pilot)
                }
                (_, Some("dart_open" | "dart_switch" | "dart_fire")) => Err("飞镖系统编号为 8".into()),
                (_,Some("radar_wave")) if slot==Some(9) && self.armor.is_some() => {
                    receipt["robot"]=Value::Null;
                    self.radar_order(team,"radar_wave",&action["radar_wave"])
                }
                (Some(i), Some(kind)) if self.robots[i].role == "sentry" => {
                    // One owner of the same operation on this tick. A bot cannot
                    // accidentally retry an unaffordable intervention at base price.
                    if let Some(rpc) = actions[i].rpc.as_object_mut() {
                        rpc.remove(kind);
                        if kind == "posture" {
                            rpc.remove("posture_enhanced");
                        } else if matches!(kind, "revive" | "confirm_revive") {
                            rpc.remove("revive");
                            rpc.remove("confirm_revive");
                        }
                    }
                    let fee = if self.robots[i].sentry_mode == "automatic" {
                        // Old local rulebooks predate this field. §5.7.2 sets 50 coins.
                        self.rules["sentry"]["commander_intervention_cost"].as_f64().unwrap_or(50.0)
                    } else {
                        0.0
                    };
                    self.apply_commander_order_2027(i, kind, action, fee).map(|total| (fee, total))
                }
                (_, None) => Err("每次仅允许一项有效的哨兵指挥操作".into()),
                _ => Err("该编号未部署哨兵".into()),
            };
            match result {
                Ok((fee, total)) => {
                    receipt["fee"] = json!(fee);
                    receipt["cost"] = json!(total);
                    self.event("commander_applied", receipt);
                }
                Err(reason) => {
                    receipt["reason"] = json!(reason);
                    self.event("commander_refused", receipt);
                }
            }
        }
    }

    fn apply_commander_order_2027(&mut self, i: usize, kind: &str, action: &Value, fee: f64) -> Result<f64, String> {
        let r = &self.robots[i];
        if r.red_card || r.main_offline() {
            return Err("该哨兵已被罚下".into());
        }
        if !r.alive && !matches!(kind, "revive" | "confirm_revive") {
            return Err("哨兵已阵亡，请使用复活指令".into());
        }
        match kind {
            "buy_ammo" => self.ammo_order_2027(i, &action["buy_ammo"], Some(fee)),
            "remote_heal" => self.heal_order_2027(i, fee),
            "revive" => self.instant_revive_order_2027(i, fee),
            "posture" => self.posture_order_2027(i, action, Some(fee)),
            "confirm_revive" => {
                if !r.sentry_manual_confirmation || r.alive || r.respawn_progress + 1e-8 < r.respawn_required {
                    return Err("仅可在手动确认模式下，战亡且复活读条完成后确认".into());
                }
                self.charge_order_2027(i, fee)?;
                self.respawn_2027(i, false);
                Ok(fee)
            }
            "marker" => {
                let point = &action["marker"];
                if !point[0].as_f64().is_some_and(|x| (0.0..=self.court.width).contains(&x))
                    || !point[1].as_f64().is_some_and(|y| (0.0..=self.court.height).contains(&y))
                {
                    return Err("标记超出场地".into());
                }
                self.charge_order_2027(i, fee)?;
                // Forward only. The sentry's own policy decides whether/how to act.
                self.robots[i].commander_marker = Some(json!({"point":point, "time":self.time()}));
                Ok(fee)
            }
            _ => Err("不支持的指挥操作".into()),
        }
    }
}
