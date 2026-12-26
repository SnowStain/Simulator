"""RMUC 2027 shared ground controller for model 2733."""
import sdk

if sdk.__package__:
    from rmuc_arena.ground_policy import act
else:
    from ground_policy import act
