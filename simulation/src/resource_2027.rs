//! Current player field. World positions are already above the sloping floor.
//! STEP instance order is a packing order and has no referee meaning.
use super::*;

#[derive(Clone, Deserialize)]
pub(super) struct Unit {
    pub instance: u32,
    pub opening: [f64;3],
    pub cap: [f64;3],
    pub axis: [f64;3],
}
#[derive(Deserialize)]
struct Seats { red: Vec<Unit>, blue: Vec<Unit> }
pub(super) fn seats(team:&str) -> &'static [Unit] {
    static SEATS: std::sync::OnceLock<Seats> = std::sync::OnceLock::new();
    let seats=SEATS.get_or_init(||serde_json::from_str(include_str!("../../config/resource_units_2027.json")).unwrap());
    if team=="red" { &seats.red } else { &seats.blue }
}
impl Unit {
    pub fn centre(&self) -> [f64;3] {
        std::array::from_fn(|j| (self.opening[j]+self.cap[j])*0.5)
    }
    pub fn exit(&self) -> [f64;3] {
        // Use the same axial extraction stroke as the heavy tool, then the
        // existing lifting stroke. Neither displacement is a referee gate.
        let at=self.centre();
        std::array::from_fn(|j| at[j]+self.axis[j]*0.12)
    }

    /// After the full axial withdrawal, only the optional vertical stroke
    /// may be shortened. The lift joint moves along local +Z on the sloping
    /// floor, while the tool centre moves up in world coordinates.
    pub(super) fn lift_stroke(&self, r: &Robot, arm: &Value, feed: [f64; 3]) -> f64 {
        use rapier3d::na::{Quaternion, UnitQuaternion, Vector3};
        let [x,y,z,w] = r.quaternion;
        let up = UnitQuaternion::new_normalize(Quaternion::new(w,x,y,z)) * Vector3::z();
        if up.z <= 0.0 { return 0.0; }
        let wrist = Vector3::from(self.exit()) - Vector3::new(r.x,r.y,r.z)
            - Vector3::from(feed).normalize() * arm["tool_length_m"].as_f64().unwrap();
        let ceiling = arm["shoulder_rest_z_m"].as_f64().unwrap() + arm["limits"][1][1].as_f64().unwrap();
        ((ceiling - wrist.dot(&up)) / up.z).clamp(0.0, 0.18)
    }
}

impl Engine {
    fn feed_axis(&self,team:&str) -> [f64;3] {
        let fixture=self.arena.field_geometry["fixtures"].as_array().unwrap().iter()
            .find(|s| s["kind"]=="resource"&&s["team"]==team).unwrap();
        std::array::from_fn(|j|fixture["pick_dir"][j].as_f64().unwrap())
    }
    pub(super) fn seat_for(&self,r:&Robot,arm:u32) -> Option<&'static Unit> {
        if !self.player_field || !self.raw_zone(self.source_index[&r.id],"resource",Some(&r.team)) {return None;}
        let feed=self.feed_axis(&r.team);
        let hand=if arm==1 { r.arm2_tip } else { r.arm_tip };
        let taken=self.collected.get(&r.team);
        let model=&self.robot_models[&r.model_slot.unwrap_or(r.slot).to_string()][if arm==0 {"arm"}else{"arm2"}];
        let error=|u:&Unit| {
            let at=u.centre();
            (0..3).map(|j|(at[j]-hand[j]).powi(2)).sum::<f64>()
        };
        seats(&r.team).iter().filter(|u| !taken.is_some_and(|list|list.contains(&u.instance)))
            .filter(|u|physics::reachable_grip(r,model,u.centre(),feed)&&physics::reachable_grip(r,model,u.exit(),feed))
            .min_by(|a,b|error(a).total_cmp(&error(b)))
    }
    // The HUD, docking assist and grab RPC must agree on a reachable, empty hand.
    pub(super) fn free_pickup_arm(&self, r: &Robot) -> u32 {
        let Some(cargo) = &r.dual_cargo else {
            return if r.arm_count == 2 { r.carried_units % 2 } else { 0 };
        };
        let Some(first) = cargo.next_arm() else { return r.arm_count };
        if self.player_field && cargo.hands[1-first].is_none() && self.seat_for(r, first as u32).is_none() {
            return (1-first) as u32;
        }
        first as u32
    }
    pub(super) fn resource_snapshot(&self,frame:&mut Value){
        for team in ["red","blue"] {
            let Some(r)=self.robots.iter().find(|r|r.team==team&&r.role=="heavy") else{continue};
            let taken=self.collected.get(team);
            let held=r.unit_pickup.as_ref().filter(|s|s.held).and_then(|s|s.instance);
            let feed=self.feed_axis(team);
            let available=|u:&Unit| !taken.is_some_and(|v|v.contains(&u.instance))&&held!=Some(u.instance);
            let target=if let Some(p)=&r.unit_pickup {p.instance}
                else if r.alive && r.units_on_board()<r.unit_capacity() {
                    let arm = self.free_pickup_arm(r);
                    self.seat_for(r, arm).map(|u| u.instance)
                } else {None};
            frame["teams"][team]["resource_target"]=json!(target.map(|id|id.to_string()));
            frame["teams"][team]["resource_units"]=Value::Array(seats(team).iter().map(|u|json!({
                "instance":u.instance.to_string(),"bore":u.opening,"axis":u.axis,"feed":feed,"available":available(u)
            })).collect());
            if let Some(p)=&r.unit_pickup {
                if let Some(id)=p.instance {
                    let state=&mut frame["robots"][self.source_index[&r.id]]["unit_pickup"];
                    state["instance"]=json!(id.to_string());
                    state["withdrawn"]=json!(p.withdrawn);
                }
            }
        }
    }
}
