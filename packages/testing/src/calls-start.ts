/**
 * Starts this process's coverage in `calls` mode (coverage.ts): a process of its caller's own that counts calls (one a
 * test starts to count work that waits on I/O) imports this module first, before any module whose calls it counts, and
 * then reads its counter (calls.ts processCalls).
 */
import { startCoverage } from "#coverage.ts"

startCoverage("calls")
