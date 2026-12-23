// 用 LINE 登入、但 LINE 沒有提供 Email 的帳號，信箱欄放「<LINE 編號>@line.invalid」佔位
// （.invalid 是保留網域，永遠寄不到）。要寄信、或把信箱交給金流之前，先用 realEmail 過濾。

const PLACEHOLDER = "@line.invalid";

export function linePlaceholderEmail(lineId: string): string {
  return `${lineId.toLowerCase()}${PLACEHOLDER}`;
}

/** 真正收得到信的信箱；佔位信箱或空值回 null。 */
export function realEmail(email: string | null | undefined): string | null {
  return email && !email.toLowerCase().endsWith(PLACEHOLDER) ? email : null;
}
