import { updateSession } from "@/libs/supabase/middleware";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, NextRequest } from "next/server";

jest.mock("@supabase/ssr", () => ({
  createServerClient: jest.fn(),
}));

describe("libs/supabase/middleware", () => {
  const OLD_ENV = process.env;
  let mockRequest: any;
  let mockSupabase: any;
  let mockResponse: any;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...OLD_ENV };
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";

    mockResponse = {
      cookies: {
        set: jest.fn(),
      },
    };

    // NextResponse.next のモックを各テストごとに制御できるように変更
    // 2回呼ばれる可能性があるため、それぞれ異なるレスポンスを返せるようにする
    const mockResponse1 = { cookies: { set: jest.fn() } };
    const mockResponse2 = { cookies: { set: jest.fn() } };
    (NextResponse.next as jest.Mock) = jest.fn()
      .mockReturnValueOnce(mockResponse1)
      .mockReturnValueOnce(mockResponse2);

    mockRequest = {
      headers: new Headers(),
      cookies: {
        getAll: jest.fn().mockReturnValue([{ name: "sb-auth", value: "token" }]),
        set: jest.fn(),
      },
      url: "http://localhost:3000",
    };

    mockSupabase = {
      auth: {
        getUser: jest.fn().mockResolvedValue({ data: { user: null } }),
      },
    };
    (createServerClient as jest.Mock).mockReturnValue(mockSupabase);
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it("should update session and return response and user", async () => {
    const fakeUser = { id: "user-123" };
    mockSupabase.auth.getUser.mockResolvedValue({ data: { user: fakeUser } });

    const result = await updateSession(mockRequest as unknown as NextRequest);

    expect(createServerClient).toHaveBeenCalledTimes(1);
    expect(mockSupabase.auth.getUser).toHaveBeenCalledTimes(1);
    expect(NextResponse.next).toHaveBeenCalled();
    expect(result).toHaveProperty("response");
    expect(result.user).toEqual(fakeUser);
  });

  it("should return user: null without throwing when getUser fails", async () => {
    mockSupabase.auth.getUser.mockRejectedValue(new Error("Network offline"));

    const result = await updateSession(mockRequest as unknown as NextRequest);

    expect(result).toHaveProperty("response");
    expect(result.user).toBeNull();
  });

  it("should handle cookie operations in middleware", async () => {
    const mockResp1 = { cookies: { set: jest.fn() } };
    const mockResp2 = { cookies: { set: jest.fn() } };
    (NextResponse.next as jest.Mock) = jest.fn()
      .mockReturnValueOnce(mockResp1)
      .mockReturnValueOnce(mockResp2);

    (createServerClient as jest.Mock).mockImplementation((url, key, options) => {
      return {
        auth: {
          getUser: async () => {
            options.cookies.getAll();
            options.cookies.setAll([{ name: "test", value: "val", options: { path: "/" } }]);
            return { data: { user: null } };
          }
        }
      };
    });

    await updateSession(mockRequest as unknown as NextRequest);
    
    expect(mockRequest.cookies.getAll).toHaveBeenCalled();
    expect(mockRequest.cookies.set).toHaveBeenCalledWith("test", "val");
    // 2回目のレスポンス（再代入されたもの）に対して呼ばれるはず
    expect(mockResp2.cookies.set).toHaveBeenCalledWith("test", "val", { path: "/" });
  });
});
