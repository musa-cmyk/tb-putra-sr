import { Module } from '@nestjs/common';
import { ControlPlaneModule } from '../control-plane/control-plane.module.js';
import { IdentityAccessModule } from '../identity-access/identity-access.module.js';
import { ReportRegistry } from './report-registry.js';
import { ReportFoundationService } from './report-foundation.service.js';
import { UnavailableAttachmentEvidence } from './attachment-evidence.js';
// Tidak ada controller/worker/file IO. Registrasi runtime tetap kosong dan menolak output.
@Module({
  imports: [ControlPlaneModule, IdentityAccessModule],
  providers: [
    { provide: ReportRegistry, useFactory: () => new ReportRegistry() },
    ReportFoundationService,
    UnavailableAttachmentEvidence,
  ],
  exports: [ReportFoundationService, UnavailableAttachmentEvidence],
})
export class FilesReportingModule {}
