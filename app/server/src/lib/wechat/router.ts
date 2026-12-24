import { createRouter } from '../channels/router'
import { wechatStore } from './state'

export const wechatRouter = createRouter(wechatStore)
