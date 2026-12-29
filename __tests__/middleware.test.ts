import { NextRequest, NextResponse } from "next/server";
import { middleware } from "@/middleware";
import { createServerClient } from "@supabase/ssr";

jest.mock("@supabase/ssr", () => ({
  createServerClient: jest.fn(),
}));

describe("middleware", () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV };
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  const createMockRequest = (pathname: string) =>
    ({
      headers: new Headers(),
      cookies: {
        getAll: jest.fn().mockReturnValue([]),
        set: jest.fn(),
      },
      url: `http://localhost:3000${pathname}`,
      nextUrl: { pathname },
    }) as unknown as NextRequest;

  it("保護ルートアクセス時に getUser() を 1 回だけ呼び、未認証なら / へリダイレクトする", async () => {
    const getUserMock = jest.fn().mockResolvedValue({ data: { user: null } });
    (createServerClient as jest.Mock).mockReturnValue({
      auth: { getUser: getUserMock },
    });

    const sessionCookies = [
      { name: "sb-access-token", value: "", maxAge: 0, path: "/" },
      { name: "sb-refresh-token", value: "", maxAge: 0, path: "/" },
    ];
    const nextResp = {
      cookies: {
        getAll: jest.fn().mockReturnValue(sessionCookies),
        set: jest.fn(),
      },
      kind: "next",
    };
    const redirectResp = {
      cookies: {
        set: jest.fn(),
      },
      kind: "redirect",
    };
    const nextSpy = jest
      .spyOn(NextResponse, "next")
      .mockReturnValue(nextResp as any);
    const redirectSpy = jest
      .spyOn(NextResponse, "redirect")
      .mockReturnValue(redirectResp as any);

    const res = await middleware(createMockRequest("/account"));

    expect(createServerClient).toHaveBeenCalledTimes(1);
    expect(getUserMock).toHaveBeenCalledTimes(1);
    expect(redirectSpy).toHaveBeenCalledWith(new URL("/", "http://localhost:3000/account"));
    expect(redirectResp.cookies.set).toHaveBeenCalledTimes(2);
    expect(redirectResp.cookies.set).toHaveBeenCalledWith(sessionCookies[0]);
    expect(redirectResp.cookies.set).toHaveBeenCalledWith(sessionCookies[1]);
    expect(res).toBe(redirectResp);

    nextSpy.mockRestore();
    redirectSpy.mockRestore();
  });

  it("保護ルートで認証済みの場合は getUser() 1 回で updateSession のレスポンスを返す", async () => {
    const getUserMock = jest.fn().mockResolvedValue({
      data: { user: { id: "user-1" } },
    });
    (createServerClient as jest.Mock).mockReturnValue({
      auth: { getUser: getUserMock },
    });

    const nextResp = { cookies: { set: jest.fn() }, kind: "next" };
    const nextSpy = jest
      .spyOn(NextResponse, "next")
      .mockReturnValue(nextResp as any);
    const redirectSpy = jest.spyOn(NextResponse, "redirect");

    const res = await middleware(createMockRequest("/liked"));

    expect(createServerClient).toHaveBeenCalledTimes(1);
    expect(getUserMock).toHaveBeenCalledTimes(1);
    expect(redirectSpy).not.toHaveBeenCalled();
    expect(res).toBe(nextResp);

    nextSpy.mockRestore();
    redirectSpy.mockRestore();
  });
});
