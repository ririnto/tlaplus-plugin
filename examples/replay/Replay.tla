---- MODULE Replay ----
EXTENDS Json, Naturals, Sequences, TLC

VARIABLE index
Events == ndJsonDeserialize("trace.ndjson")
ASSUME Len(Events) > 0
Current == Events[index]

Start == index = 1
Advance == index' = IF index < Len(Events) THEN index + 1 ELSE index
TraceAccepted == TLCGet("stats").diameter = Len(Events)
====
