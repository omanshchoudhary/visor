const appUrl = import.meta.env.VITE_APP_URL;

export const registerUrl = appUrl ? `${appUrl}/register` : undefined;
export const loginUrl = appUrl ? `${appUrl}/login` : undefined;
