export interface DiscordBotProfile {
  id: string;
  username: string;
  discriminator: string;
  avatar: string | null;
  avatarUrl: string | null;
}

const DISCORD_API_BASE = 'https://discord.com/api/v10';

export function buildDiscordAvatarUrl(botId: string, avatarHash: string | null): string | null {
  if (!avatarHash) return null;
  const ext = avatarHash.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${encodeURIComponent(botId)}/${encodeURIComponent(avatarHash)}.${ext}?size=256`;
}

export function buildDiscordInviteUrl(clientId: string, permissions = '8'): string {
  const cleanPerms = /^\d+$/.test(permissions) ? permissions : '8';
  return `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&permissions=${cleanPerms}&scope=bot%20applications.commands`;
}

export async function fetchDiscordBotProfile(token: string): Promise<DiscordBotProfile> {
  const response = await fetch(`${DISCORD_API_BASE}/users/@me`, {
    method: 'GET',
    headers: {
      Authorization: `Bot ${token.trim()}`,
      'User-Agent': 'DZ-HOST (https://dzhost.app, 1.0)',
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('توكن البوت غير صالح أو تم إلغاؤه من Discord Developer Portal.');
    }
    if (response.status === 429) {
      throw new Error('تم تجاوز حد الطلبات في Discord API، يرجى المحاولة بعد قليل.');
    }
    throw new Error(`فشل الاتصال بـ Discord API (رمز الحالة ${response.status}).`);
  }

  const data = (await response.json()) as {
    id: string;
    username: string;
    discriminator?: string;
    avatar?: string | null;
  };

  return {
    id: data.id,
    username: data.username,
    discriminator: data.discriminator ?? '0',
    avatar: data.avatar ?? null,
    avatarUrl: buildDiscordAvatarUrl(data.id, data.avatar ?? null),
  };
}

export async function updateDiscordBotProfile(
  token: string,
  payload: { username?: string; avatarDataUri?: string | null }
): Promise<DiscordBotProfile> {
  const body: Record<string, string | null> = {};
  if (payload.username && payload.username.trim().length > 0) {
    body.username = payload.username.trim();
  }
  if (payload.avatarDataUri !== undefined) {
    body.avatar = payload.avatarDataUri;
  }

  if (Object.keys(body).length === 0) {
    throw new Error('يرجى إدخال اسم جديد أو صورة جديدة للتحديث.');
  }

  const response = await fetch(`${DISCORD_API_BASE}/users/@me`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bot ${token.trim()}`,
      'Content-Type': 'application/json',
      'User-Agent': 'DZ-HOST (https://dzhost.app, 1.0)',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let detail = '';
    try {
      const errJson = (await response.json()) as { message?: string };
      if (errJson?.message) detail = ` (${errJson.message})`;
    } catch {
      // ignore json parse failure
    }
    if (response.status === 401) {
      throw new Error('توكن البوت غير صالح لتنفيذ التحديث على Discord.');
    }
    if (response.status === 429) {
      throw new Error('Discord يفرض حداً مؤقتاً على تغيير الاسم أو الصورة، انتظر بضع دقائق.');
    }
    throw new Error(`تعذر تحديث ملف البوت على Discord${detail}.`);
  }

  const data = (await response.json()) as {
    id: string;
    username: string;
    discriminator?: string;
    avatar?: string | null;
  };

  return {
    id: data.id,
    username: data.username,
    discriminator: data.discriminator ?? '0',
    avatar: data.avatar ?? null,
    avatarUrl: buildDiscordAvatarUrl(data.id, data.avatar ?? null),
  };
}

export interface DiscordOAuthUserProfile {
  id: string;
  username: string;
  globalName: string | null;
  email: string | null;
  verified: boolean;
  avatarUrl: string;
}

export function buildDiscordUserAvatarUrl(
  userId: string,
  avatarHash: string | null | undefined,
  discriminator?: string
): string {
  if (avatarHash) {
    const ext = avatarHash.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${encodeURIComponent(userId)}/${encodeURIComponent(avatarHash)}.${ext}?size=128`;
  }
  try {
    const index =
      discriminator && discriminator !== '0'
        ? Number(discriminator) % 5
        : Number((BigInt(userId) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${Math.abs(index) % 6}.png`;
  } catch {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
}

export async function exchangeDiscordOAuthCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<{ accessToken: string; tokenType: string }> {
  const body = new URLSearchParams({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
  });

  const response = await fetch(`${DISCORD_API_BASE}/oauth2/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'DZ-HOST (https://dzhost.app, 1.0)',
    },
    body: body.toString(),
  });

  if (!response.ok) {
    let errText = '';
    try {
      const errJson = (await response.json()) as { error_description?: string; error?: string };
      errText = errJson.error_description || errJson.error || '';
    } catch {
      // ignore
    }
    throw new Error(
      errText
        ? `فشل التحقق من رمز Discord OAuth2: ${errText}`
        : `فشل التحقق من رمز Discord OAuth2 (${response.status}).`
    );
  }

  const data = (await response.json()) as { access_token?: string; token_type?: string };
  if (!data.access_token) {
    throw new Error('لم يُرجع Discord رمز وصول صالحاً.');
  }

  return {
    accessToken: data.access_token,
    tokenType: data.token_type || 'Bearer',
  };
}

export async function fetchDiscordOAuthUser(accessToken: string): Promise<DiscordOAuthUserProfile> {
  const response = await fetch(`${DISCORD_API_BASE}/users/@me`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': 'DZ-HOST (https://dzhost.app, 1.0)',
    },
  });

  if (!response.ok) {
    throw new Error(`تعذر جلب بيانات حساب Discord (${response.status}).`);
  }

  const data = (await response.json()) as {
    id: string;
    username: string;
    global_name?: string | null;
    discriminator?: string;
    avatar?: string | null;
    email?: string | null;
    verified?: boolean;
  };

  return {
    id: data.id,
    username: data.username,
    globalName: data.global_name ?? null,
    email: data.email ?? null,
    verified: Boolean(data.verified),
    avatarUrl: buildDiscordUserAvatarUrl(data.id, data.avatar, data.discriminator),
  };
}

