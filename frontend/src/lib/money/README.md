# Money values

`cad.ts` formats signed integer CAD cents without converting the amount to a
floating-point currency value. Parsing accepts at most two decimal places and
returns `null` when the exact cents exceed JavaScript's safe-integer range.
