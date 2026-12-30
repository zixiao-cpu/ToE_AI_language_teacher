package com.zixiaocpu.snug;

/** Only deliberately written messages are shown to users. */
final class Failure extends Exception {
    private static final long serialVersionUID = 1L;
    Failure(String message) { super(message); }
}
