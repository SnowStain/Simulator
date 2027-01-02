//! One battle line per side. Only fighting vehicles occupy places in it.
//! All positions below use the team's attacking direction.
use super::*;

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub(super) enum Phase {
    #[default]
    Assemble,
    Advance,
    Assault,
    Regroup,
    Defend,
}
#[derive(Default)]
pub(super) struct Formation {
    pub(super) rapid: bool,
    pub(super) regroup_delay: f64,
    phase: Phase,
    point: Option<u32>,
    wing: Option<u32>,
    lane: usize,
    rendezvous: bool,
    regroup_forward: bool,
    regroup_until: f64,
    hold_post: bool,
    settled: Option<f64>,
    staged_forward: bool,
    gate_cleared: bool,
    entering: bool,
    defend_until: f64,
    pub(super) prepare: bool,
    pub(super) strike: bool,
}

impl Formation {
    pub(super) fn may_flank(&self, slot: u32) -> bool {
        self.phase == Phase::Advance && self.wing == Some(slot)
    }

    pub(super) fn attacking(&self) -> bool {
        self.phase == Phase::Assault
    }

    pub(super) fn plan(
        &mut self,
        t: f64,
        group: &[&Robot],
        local: impl Fn(P) -> P,
        leader: Option<u32>,
        raid: Option<&Raid>,
        lanes: [f64; 2],
        defend: bool,
        automatic: bool,
        staging: bool,
        vulnerable: bool,
        open: bool,
        empowered: bool,
    ) {
        let depth = |r: &Robot| local(pos(r))[0];
        let point = group.iter().copied().min_by_key(|r| {
            (
                !raid.is_some_and(|a| a.slot == r.slot),
                r.role != "infantry",
                open && vulnerable && depth(r) < 17. && !(self.entering && self.point == Some(r.slot)),
                Some(r.slot) != leader,
                Some(r.slot) != self.point,
                r.slot,
            )
        });
        let wing = point.and_then(|p| {
            group
                .iter()
                .copied()
                .filter(|r| r.slot != p.slot)
                .min_by(|a, b| {
                    // Don't transfer the escort to a passing vehicle. Only
                    // replace a still-eligible wing if it has fallen behind.
                    let keep =
                        |r: &Robot| Some(r.slot) == self.wing && distance(pos(p), pos(r)) <= 7.;
                    keep(b)
                        .cmp(&keep(a))
                        .then_with(|| distance(pos(p), pos(a)).total_cmp(&distance(pos(p), pos(b))))
                })
        });
        let old = (self.point, self.wing);
        self.point = point.map(|r| r.slot);
        self.wing = wing.map(|r| r.slot);
        let changed = old != (self.point, self.wing);
        if let Some(a) = raid {
            self.lane = a.lane;
        } else if old.0 != self.point {
            let y = point.map_or(7.5, |r| local(pos(r))[1]);
            self.lane = if lanes[0] == lanes[1] {
                usize::from(y > 7.5)
            } else {
                usize::from(lanes[0] > lanes[1])
            };
        }
        let pair = point.zip(wing);
        let front = pair.map_or(0., |(p, w)| depth(p).min(depth(w)));
        let gap = pair.map_or(f64::INFINITY, |(p, w)| distance(pos(p), pos(w)));
        let furthest =
            pair.map_or_else(|| point.map_or(0., depth), |(p, w)| depth(p).max(depth(w)));
        // Once split, both stay on the same rendezvous order until the rear
        // actually catches up. Merely backing across the entry line is not
        // a release. Leave margin for the two distinct rally coordinates.
        // Once the approach is covered, a detour around the high ground
        // must not send the point back to midfield. Require a real partner.
        self.entering = vulnerable && open && !defend && !staging && pair.is_some()
            && if (self.entering || self.phase==Phase::Assault) && !changed {
                // The point can reach 23.55 while the wing still crosses
                // midfield. It must not be recalled at the launch threshold.
                front >= 12. && furthest >= 16. && gap <= 10.
            } else {
                front >= 14. && furthest >= 17. && gap <= 7.
            };
        if self.entering || !automatic && pair.is_some() && gap <= 7. {
            self.rendezvous = false;
            self.settled = None;
        } else if pair.is_none()
            || gap > 7.
            || front < 8.5 && furthest > 13.
            || automatic && raid.is_none() && changed && (self.phase == Phase::Regroup
                || old.0.is_some() && !empowered && (front < 9. || gap > 4.8))
        {
            self.rendezvous = true;
            self.settled = None;
        } else if self.rendezvous {
            if changed || gap > 4.8 || front < 9. {
                self.settled = None;
            } else if t - *self.settled.get_or_insert(t) >= (if self.rapid { 0.2 } else { 0.6 + self.regroup_delay * 0.25 }) && t >= self.regroup_until {
                self.rendezvous = false;
                self.settled = None;
            }
        }
        // Keep a joint order through camera dropouts. A genuine bypass raid
        // can supersede this hold, and a lost escort cancels assault at once.
        if !automatic || raid.is_some() || empowered {
            self.defend_until = 0.;
        } else if defend {
            self.defend_until = t + 1. + self.regroup_delay;
        }
        if staging && self.phase != Phase::Assemble {
            self.staged_forward = front >= 13. && gap <= 5.;
        }
        if front < 12. || gap > 7. {
            self.staged_forward = false;
        }
        let together = front >= 13. && gap <= 5.;
        // Advancing to the armour switch can stretch the pair beyond
        // the launch radius. Only the regroup boundary ends that push.
        let holding = self.phase == Phase::Assault && !changed && front >= 12. && gap <= 7.;
        let previous = self.phase;
        self.phase = if defend || t < self.defend_until && !staging && !self.entering {
            Phase::Defend
        } else if staging {
            Phase::Assemble
        } else if pair.is_none() || self.rendezvous {
            Phase::Regroup
        } else if self.entering || vulnerable && (together || holding) {
            Phase::Assault
        } else {
            Phase::Advance
        };
        // A stretched pair on the far side meets at the post. Do not send
        // both all the way home and immediately relaunch the same attack.
        if self.phase == Phase::Regroup {
            if previous != Phase::Regroup {
                self.regroup_forward = front >= 11.5 && furthest >= 16.
                    || automatic && matches!(previous,Phase::Advance|Phase::Assault)
                        && furthest>=14. && (front>=9. || pair.is_none());
                self.regroup_until = if !automatic { t } else if self.rapid { t + 0.65 } else { t + 2.1 + self.regroup_delay };
            }
            // Let a replacement catch up to the surviving point at the post.
            // Never renew the deadline by swapping partners or crossing 16 m.
            if self.hold_post && pair.is_some() && front>=9. && furthest>=14. {
                self.regroup_forward=true;
            }
            if pair.is_none() || front < 8.5 {
                self.regroup_forward = false;
            }
        } else {
            self.regroup_until = t;
        }
        self.hold_post = automatic && pair.is_none() && t < self.regroup_until
            && furthest >= if self.hold_post || matches!(previous,Phase::Advance|Phase::Assault) {14.} else {16.};
        if self.phase!=Phase::Assault || changed {
            self.gate_cleared=false;
        }
        if self.phase==Phase::Assault && (front>=18. && furthest>=20.
            || self.entering && (front>=16. && furthest>=18. || furthest>=20.)) {
            self.gate_cleared=true;
        }
        self.prepare =
            matches!(self.phase, Phase::Advance | Phase::Assemble) && front >= 9. && gap <= 6.;
        self.strike = self.phase == Phase::Assault
            || self.phase == Phase::Advance && (together || empowered && self.prepare);
    }

    pub(super) fn assignment(
        &self,
        r: &Robot,
        at: P,
        raid: Option<&Raid>,
        captured: bool,
        open: bool,
        can_open: bool,
        push: bool,
    ) -> (&'static str, &'static [P]) {
        let point = Some(r.slot) == self.point;
        let wing = Some(r.slot) == self.wing;
        let lane = self.lane;
        let card = if point {
            lane
        } else if wing {
            2
        } else {
            1 - lane
        };
        let post = &AWAY[card..=card];
        let screen = &SCREEN[card..=card];
        if self.phase == Phase::Defend {
            return ("recover_post", &HOME[card..=card]);
        }
        if self.phase == Phase::Regroup {
            // Don't rotate a surviving point off a card it is already holding
            // for a brief escort change. Never launch a solo vehicle from home.
            if point && self.hold_post {
                return (if captured {"hold"} else {"regroup"}, post);
            }
            return ("regroup", if self.regroup_forward { post } else { screen });
        }
        if self.phase == Phase::Assemble {
            return ("rally", if self.staged_forward { post } else { screen });
        }
        if raid.is_some_and(|a| r.slot == a.slot && !a.through) {
            return ("bypass", screen);
        }
        if self.phase == Phase::Assault {
            if point && r.role == "infantry" {
                if open {
                    return (
                        if raid.is_some() { "raid" } else { "siege" },
                        &SIEGE[lane..=lane],
                    );
                }
                if captured && can_open {
                    return ("open", OPEN);
                }
            }
            if wing && (open || captured && can_open) {
                // Take the near firing position while the point opens armour,
                // or cross the card one vehicle behind it.
                let flank=1-lane;
                return if open && self.gate_cleared {
                    ("cover", &SIEGE[flank..=flank])
                } else {
                    ("cover", &GATE[flank..=flank])
                };
            }
        }
        // Bring the rear up to the same card. Keep a gap between firing
        // positions so the wing doesn't drive into the back of the point.
        if at[0] > 18.5 && self.phase != Phase::Assault {
            return ("regroup", post);
        }
        if point {
            if raid.is_some() {
                ("breach", post)
            } else if captured {
                ("hold", post)
            } else if push {
                ("push", post)
            } else {
                ("capture", post)
            }
        } else if wing {
            ("push", post)
        } else {
            ("support", post)
        }
    }
}

#[test]
fn exposed_base_releases_pair_and_keeps_lanes_during_a_detour() {
    let mut e=Engine::new(42,420.,"rmuc2027").unwrap();
    let mut f=Formation::default();
    for (t,front,wing,open,danger,expected) in [
        (0.,16.,8.,true,false,"regroup"),
        (0.5,18.5,16.,true,false,"siege"),
        (1.,22.5,14.5,true,false,"siege"),
        (1.05,22.5,13.5,true,false,"siege"),
        (1.1,22.5,14.5,true,true,"recover_post"),
        (3.,22.5,14.5,false,false,"regroup"),
    ] {
        for r in e.robots.iter_mut().filter(|r|r.team=="red" && r.role=="infantry") {
            r.x=if r.slot==3 {front} else {wing};
            r.y=7.5;
        }
        let cars:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role=="infantry").collect();
        f.plan(t,&cars,|p|p,Some(3),None,[0.;2],danger,true,false,open,open,false);
        for r in &cars {
            let (job,points)=f.assignment(r,pos(r),None,open,open,true,false);
            if r.slot==3 {assert_eq!(job,expected);}
            if expected=="siege" {
                assert_eq!(points[0],SIEGE[usize::from(r.slot==4)]);
            }
        }
    }
}

#[test]
fn brief_loss_of_escort_keeps_an_occupied_post_but_has_a_deadline() {
    let mut e=Engine::new(42,420.,"rmuc2027").unwrap();
    let r=e.robots.iter_mut().find(|r|r.id=="red-3").unwrap();
    [r.x,r.y]=AWAY[0];
    let mut f=Formation::default();
    for (t,job) in [(5.,"hold"),(6.,"hold"),(7.2,"regroup")] {
        f.plan(t,&[r],|p|p,Some(3),None,[0.;2],false,true,false,true,true,false);
        assert_eq!(f.assignment(r,pos(r),None,true,true,true,false).0,job);
    }
}

#[test]
fn returning_escort_joins_at_post_without_recalling_the_point() {
    let mut e=Engine::new(42,420.,"rmuc2027").unwrap();
    let mut f=Formation::default();
    for (time,front,wing) in [(0.,16.5,14.),(0.2,16.1,0.),(0.5,15.9,0.),(1.,16.2,10.)] {
        for r in e.robots.iter_mut().filter(|r|r.team=="red" && r.role=="infantry") {
            r.x=if r.slot==3 {front} else {wing};
            r.y=7.5;
        }
        let group:Vec<_>=e.robots.iter().filter(|r|r.team=="red" && r.role=="infantry" && r.x>0.).collect();
        f.plan(time,&group,|p|p,Some(3),None,[0.;2],false,true,false,false,false,false);
        for r in group {
            let (_,goal)=f.assignment(r,pos(r),None,true,false,false,false);
            assert_eq!(goal[0][0],AWAY[0][0]);
        }
    }
}

#[test]
fn opening_pair_keeps_its_order_through_a_short_detour() {
    let mut e = Engine::new(42, 420., "rmuc2027").unwrap();
    let mut f = Formation::default();
    for (tick, gap, expected) in [
        (0, 4.8, "open"),
        (1, 6.3, "open"),
        (2, 4.9, "open"),
        (3, 6.7, "open"),
        (4, 7.2, "regroup"),
        (5, 5.9, "regroup"),
        (6, 4.4, "regroup"),
        (14, 4.4, "regroup"),
        (26, 4.4, "open"),
    ] {
        for r in e
            .robots
            .iter_mut()
            .filter(|r| r.team == "red" && r.role == "infantry")
        {
            r.x = if r.slot == 3 { 21. } else { 21. - gap };
            r.y = 7.5;
        }
        let group: Vec<_> = e
            .robots
            .iter()
            .filter(|r| r.team == "red" && r.role == "infantry")
            .collect();
        f.plan(
            tick as f64 * 0.1,
            &group,
            |p| p,
            Some(3),
            None,
            [0.; 2],
            false,
            true,
            false,
            true,
            false,
            false,
        );
        let p = group.iter().find(|r| r.slot == 3).unwrap();
        if expected == "regroup" {
            for r in &group {
                assert_eq!(f.assignment(r, pos(r), None, true, false, true, false).1[0][0], AWAY[0][0]);
            }
        }
        assert_eq!(
            f.assignment(p, pos(p), None, true, false, true, false).0,
            expected
        );
    }
}
