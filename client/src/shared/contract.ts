/**
 * The song server's contract, as the client sees it. It lives in the shared
 * package, so the server and the client cannot drift apart; this file is the
 * one place the client reaches for it.
 */
export * from "../../../shared/src/contract";
