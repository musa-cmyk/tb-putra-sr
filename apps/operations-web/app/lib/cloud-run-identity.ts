import { GoogleAuth } from 'google-auth-library';

export interface CloudRunIdentityTokenProvider {
  getToken(audience: string): Promise<string>;
}

interface GoogleIdTokenClient {
  idTokenProvider: {
    fetchIdToken(audience: string): Promise<string>;
  };
}

interface GoogleAuthClient {
  getIdTokenClient(audience: string): Promise<GoogleIdTokenClient>;
}

export class GoogleCloudRunIdentityTokenProvider implements CloudRunIdentityTokenProvider {
  constructor(private readonly auth: GoogleAuthClient = new GoogleAuth()) {}

  async getToken(audience: string): Promise<string> {
    const client = await this.auth.getIdTokenClient(audience);
    const token = (await client.idTokenProvider.fetchIdToken(audience)).trim();
    if (!token) throw new Error('Google identity token provider returned an empty token');
    return token;
  }
}
