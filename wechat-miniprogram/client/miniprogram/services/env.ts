import { apiBase } from '../config/env'

export const API_BASE = apiBase(wx.getAccountInfoSync().miniProgram.envVersion)
