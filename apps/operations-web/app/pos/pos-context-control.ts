// Kontrol navigasi editor saja; bukan izin atau perubahan konteks server.
export interface PosContextControl {
  requestSwitch(continueNavigation?: () => void): void;
}
export type RegisterPosContextControl = (control: PosContextControl) => () => void;
