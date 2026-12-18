import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import Sidebar from "@/components/sidebar/Sidebar";
import { usePathname } from "next/navigation";
import usePlayer from "@/hooks/player/usePlayer";
import { useUser } from "@/hooks/auth/useUser";

// モックの設定
jest.mock("next/navigation", () => ({
  usePathname: jest.fn(),
  useRouter: jest.fn(),
}));
jest.mock("@/hooks/player/usePlayer");
jest.mock("@/hooks/auth/useUser");
jest.mock("next/image", () => ({
  __esModule: true,
  default: (props: any) => <img {...props} />,
}));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ children, href }: any) => <a href={href}>{children}</a>,
}));

// UIコンポーネントのモック
jest.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: any) => <div>{children}</div>,
  PopoverTrigger: ({ children }: any) => <div>{children}</div>,
  PopoverContent: ({ children }: any) => <div>{children}</div>,
}));

// Studio と UserCard もモック化
jest.mock("@/components/sidebar/Studio", () => ({
  __esModule: true,
  default: ({ isCollapsed }: { isCollapsed: boolean }) => (
    <div data-testid="studio-mock">{isCollapsed ? "C" : "Expanded Studio"}</div>
  ),
}));
jest.mock("@/components/sidebar/UserCard", () => ({
  __esModule: true,
  default: ({ userDetails, isCollapsed }: any) => (
    <div data-testid="user-card-mock">
      {isCollapsed ? "UC" : userDetails?.full_name || "Guest"}
    </div>
  ),
}));

describe("Sidebar", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (usePathname as unknown as jest.Mock).mockReturnValue("/");
    (usePlayer as unknown as jest.Mock).mockImplementation(
      (selector?: (s: any) => any) => {
        const state = { activeId: null };
        return selector ? selector(state) : state;
      },
    );
    (useUser as unknown as jest.Mock).mockReturnValue({
      user: { id: "user-1" },
      userDetails: { full_name: "Test User" },
    });
  });

  it("正しくレンダリングされ、ナビゲーション項目が表示される", () => {
    render(
      <Sidebar>
        <div data-testid="content">Page Content</div>
      </Sidebar>
    );

    expect(screen.getByText("ホーム")).toBeInTheDocument();
    expect(screen.getByText("検索")).toBeInTheDocument();
    expect(screen.getByText("ローカル")).toBeInTheDocument();
    expect(screen.getByText("Pulse")).toBeInTheDocument();
    expect(screen.getByText("BADWAVE")).toBeInTheDocument();
    expect(screen.getByTestId("content")).toBeInTheDocument();
  });

  it("サイドバーの折りたたみが動作する", () => {
    render(
      <Sidebar>
        <div>Content</div>
      </Sidebar>
    );

    // 最初は展開されているので BadWave のテキストが存在する
    expect(screen.getByText("BADWAVE")).toBeInTheDocument();

    // 折りたたみボタンをクリック
    const collapseButton = screen.getAllByRole("button")[0];
    fireEvent.click(collapseButton);

    // 折りたたまれると BadWave のテキストが表示されない (isCollapsed = true)
    expect(screen.queryByText("BADWAVE")).not.toBeInTheDocument();

    // Studio と UserCard が折りたたみ状態を反映していることを確認
    expect(screen.getByTestId("studio-mock")).toHaveTextContent("C");
    expect(screen.getByTestId("user-card-mock")).toHaveTextContent("UC");
  });

  it("ログインしている場合はライブラリボタンが表示される", () => {
    render(
      <Sidebar>
        <div>Content</div>
      </Sidebar>
    );

    expect(screen.getByText("[ LIBRARY ]")).toBeInTheDocument();
  });

  it("ログインしていない場合はライブラリボタンが表示されない", () => {
    (useUser as jest.Mock).mockReturnValue({
      user: null,
      userDetails: null,
    });

    render(
      <Sidebar>
        <div>Content</div>
      </Sidebar>
    );

    expect(screen.queryByText("[ LIBRARY ]")).not.toBeInTheDocument();
  });

  it("usePlayer をセレクタ付きで購読し、activeId があるときだけプレイヤー分の高さ調整を適用する", () => {
    (usePlayer as unknown as jest.Mock).mockImplementation(
      (selector?: (s: any) => any) => {
        const state = { activeId: "song-1" };
        return selector ? selector(state) : state;
      },
    );

    const { container } = render(
      <Sidebar>
        <div>Content</div>
      </Sidebar>
    );

    expect(
      (usePlayer as unknown as jest.Mock).mock.calls.every(
        ([selector]) => typeof selector === "function",
      ),
    ).toBe(true);
    expect(container.firstChild).toHaveClass("h-[calc(100%-80px)]");
  });
});
