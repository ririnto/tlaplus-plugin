---- MODULE Responses ----
EXTENDS Replay

ASSUME [i \in DOMAIN Events |-> Events[i].violation] = <<FALSE, TRUE, FALSE>>

Consistent ==
    /\ Current.failed = Current.isError
    /\ Current.failed = Current.violation
    /\ Current.exitCode = (IF Current.violation THEN 12 ELSE 0)
====
