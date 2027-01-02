//! Local ground target selection within the commander's firing lane.
//! Split thresholds are fitted offline by scripts/uc_local_tree.py.
//! Only a fresh local sighting can enter this tree. The actual trigger
//! still requires the shooter's own exposed plate measurement.
use super::*;

const CLOSE_M: f64 = 4.5;
const APPROACH_MPS: f64 = 1.0;
const FINISH_HP: f64 = 0.2;

fn priority(assigned: bool, d: f64, closing: f64, hp: f64) -> u8 {
    if assigned {
        return 0;
    }
    let threat = d <= CLOSE_M || closing > APPROACH_MPS;
    match (threat, hp <= FINISH_HP) {
        (true, true) => 1,
        (true, false) => 2,
        (false, true) => 3,
        (false, false) => 4,
    }
}

pub(super) fn choose(
    e: &Engine,
    r: &Robot,
    o: &Order,
    tracks: &BTreeMap<String, Track>,
    goal: P,
) -> Option<String> {
    let range = if r.role == "heavy" { 12. } else { 9.5 };
    let here = pos(r);
    o.visible
        .iter()
        .filter_map(|id| {
            let m = tracks.get(id)?;
            let d = distance(here, m.p);
            if m.seen != e.time() || d > range {
                return None;
            }
            let assigned = o.focus.as_ref() == Some(id);
            let objective = distance(m.p, goal);
            if !assigned && d > 4.5 && objective > 5. {
                return None;
            }
            let closing = ((here[0] - m.p[0]) * m.v[0] + (here[1] - m.p[1]) * m.v[1]) / d.max(1e-6);
            Some((
                priority(assigned, d, closing, m.hp),
                d + 0.5 * objective + 3. * m.hp,
                id,
            ))
        })
        .min_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.total_cmp(&b.1))
                .then_with(|| a.2.cmp(b.2))
        })
        .map(|(_, _, id)| id.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_before_contact_then_finish() {
        assert!(priority(true, 8., 0., 1.) < priority(false, 1., 0., 0.1));
        assert!(priority(false, 1., 0., 0.1) < priority(false, 1., 0., 1.));
        assert!(priority(false, 7., 3., 1.) < priority(false, 7., -3., 0.1));
    }

    #[test]
    fn reject_stale_unseen_and_unrelated_reports() {
        let e = Engine::new_with_terrain(42, 420., "rmuc2027", None, None, true).unwrap();
        let r = e
            .robots
            .iter()
            .find(|r| r.role == "infantry" && r.team == "red")
            .unwrap();
        let mut order = Order {
            job: "hold",
            crossfire_interval: None,
            points: HOME,
            focus: Some("blue-3".into()),
            fire_target: None,
            watch: None,
            visible: vec![],
            pursue: None,
            reserve: 0,
            save_for_heavy: false,
            defer_reload: false,
            refill_at: None,
            captain: Some(6),
            scout_focus: false,
        };
        let mut tracks = BTreeMap::new();
        tracks.insert(
            "blue-3".into(),
            Track {
                p: [r.x + 7., r.y],
                v: [0., 0.],
                seen: e.time(),
                hp: 1.,
            },
        );
        assert!(choose(&e, r, &order, &tracks, pos(r)).is_none());
        order.visible.push("blue-3".into());
        assert_eq!(
            choose(&e, r, &order, &tracks, pos(r)).as_deref(),
            Some("blue-3")
        );
        order.focus = None;
        assert!(choose(&e, r, &order, &tracks, pos(r)).is_none());
        tracks.get_mut("blue-3").unwrap().seen -= 0.1;
        assert!(choose(&e, r, &order, &tracks, [r.x + 7., r.y]).is_none());
    }
}
