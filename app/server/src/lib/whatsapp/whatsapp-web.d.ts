/** The part of whatsapp-web.js that the channel uses. The package brings its own types, but it is
 * not there in a normal install, and the typecheck must pass without it. */
declare module 'whatsapp-web.js' {
  export interface Message {
    fromMe: boolean
    id: { remote: string }
    body: string
    hasMedia: boolean
    reply(content: string | MessageMedia, chatId?: string, options?: { caption?: string }): Promise<Message>
  }

  export class MessageMedia {
    static fromFilePath(path: string): MessageMedia
    filename?: string | null
  }

  export class LocalAuth {
    constructor(options: { dataPath: string })
  }

  export class Client {
    constructor(options: { authStrategy: LocalAuth; puppeteer: { headless: boolean; args: string[] } })
    info: { wid: { _serialized: string } }
    pupPage?: { evaluate(script: string): Promise<unknown> }
    on(event: 'qr' | 'auth_failure' | 'disconnected', listener: (text: string) => void): this
    on(event: 'authenticated' | 'ready', listener: () => void): this
    on(event: 'message_create', listener: (message: Message) => void): this
    initialize(): Promise<void>
    logout(): Promise<void>
    destroy(): Promise<void>
  }
}
