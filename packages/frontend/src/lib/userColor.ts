function userHue(userId: string): number {
  let h = 0;
  for (let i = 0; i < userId.length; i++) {
    h = (h * 31 + userId.charCodeAt(i)) & 0xffffffff;
  }
  return Math.abs(h) % 360;
}

export function userColor(userId: string): string {
  return `hsl(${userHue(userId)} 70% 50%)`;
}

export function userColorLight(userId: string): string {
  return `hsl(${userHue(userId)} 70% 80%)`;
}
