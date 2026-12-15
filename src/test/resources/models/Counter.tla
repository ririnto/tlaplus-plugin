----------------------------- MODULE Counter -----------------------------
EXTENDS Naturals, TLCExt
ASSUME TLCFP(0) # TLCFP(1)
VARIABLE x
Init == x = 0
Next == x' = (x + 1) % 3
TypeOK == x \in 0..2
=============================================================================
