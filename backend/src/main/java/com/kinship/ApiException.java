package com.kinship;

/** 带 HTTP 状态码的业务异常；detail 会原样放进 {"detail": ...} 响应。 */
public class ApiException extends RuntimeException {

    private final int status;
    private final Object detail;

    public ApiException(int status, Object detail) {
        super(String.valueOf(detail));
        this.status = status;
        this.detail = detail;
    }

    public int status() {
        return status;
    }

    public Object detail() {
        return detail;
    }
}