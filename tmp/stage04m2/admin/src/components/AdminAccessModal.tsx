import React, { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { ShieldCheck, X } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { BOOTSTRAPPED_ADMIN_EMAILS, BOOTSTRAPPED_ADMIN_UIDS } from '../lib/adminAllowlist';

interface AdminRecord {
  uid: string;
  email: string;
  displayName: string;
}

interface AdminAccessModalProps {
  open: boolean;
  onClose: () => void;
}

export function AdminAccessModal({ open, onClose }: AdminAccessModalProps) {
  const { lang } = useLanguage();
  const [admins, setAdmins] = useState<AdminRecord[]>([]);

  useEffect(() => {
    if (!open) return;
    const unsubscribe = onSnapshot(
      collection(db, 'admins'),
      (snapshot) => {
        const list: AdminRecord[] = snapshot.docs.map((d) => {
          const data = d.data() as { email?: string; displayName?: string };
          return {
            uid: d.id,
            email: data.email || '',
            displayName: data.displayName || '',
          };
        });
        setAdmins(list);
      },
      (err) => {
        try {
          handleFirestoreError(err, OperationType.LIST, 'admins');
        } catch {
          // Ignore read error if offline or restricted
        }
      }
    );
    return () => unsubscribe();
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-3xl bg-[#F5F0E6] p-6 shadow-2xl space-y-5 border border-[#C9A227]/40">
        <div className="flex items-center justify-between border-b border-[#1A3C2F]/10 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#1A3C2F] text-[#C9A227]">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-[#1A3C2F]">
                {lang === 'ar' ? 'سجل صلاحيات الإدارة (قراءة فقط)' : 'Admin Access & Allowlist (Read-Only)'}
              </h2>
              <p className="text-xs text-[#546E61]">
                {lang === 'ar'
                  ? 'إدارة الحسابات المصرح لها في نظام بالم مترك'
                  : 'Authorized administrator allowlist and registry'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#EAE2D0] text-[#1A3C2F] hover:bg-[#D3C7AE] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 text-xs sm:text-sm text-[#1A3C2F]">
          <div className="rounded-2xl bg-[#FFF8E1] border border-[#C9A227]/50 p-4 space-y-2">
            <p className="font-extrabold text-[#7A5B06]">
              {lang === 'ar'
                ? 'ملاحظة أمنية: وثائق /admins/{uid} محميّة وصارمة'
                : 'Security Notice: /admins/{uid} documents are strictly immutable'}
            </p>
            <p className="text-xs text-[#7A5B06] leading-relaxed">
              {lang === 'ar'
                ? 'لمنع تصعيد الصلاحيات، لا يمكن تعديل أو إنشاء سجلات /admins من واجهة العميل. تُدار الصلاحيات حصرياً عبر بريد البيئة المعتمد، رموز UID المعتمدة، أو وحدة تحكم Firebase (Admin SDK).'
                : 'To prevent privilege escalation, client-side creation or modification of /admins documents is disabled. Administrators are authenticated via verified allowlisted emails, hardcoded UIDs, or Firebase Console (Admin SDK).'}
            </p>
          </div>

          <div className="space-y-2">
            <p className="font-extrabold text-xs uppercase tracking-wider text-[#546E61]">
              {lang === 'ar' ? 'عناوين البريد الإلكتروني المعتمدة' : 'Bootstrapped Admin Emails'}
            </p>
            <ul className="rounded-2xl border border-[#1A3C2F]/15 bg-white p-3 space-y-1.5 font-en text-xs">
              {BOOTSTRAPPED_ADMIN_EMAILS.map((email) => (
                <li key={email} className="flex items-center justify-between font-bold text-[#1A3C2F]">
                  <span>{email}</span>
                  <span className="rounded-md bg-[#DCE8DE] px-2 py-0.5 text-[10px] text-[#1E6B38]">
                    {lang === 'ar' ? 'معتمد' : 'Authorized'}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2">
            <p className="font-extrabold text-xs uppercase tracking-wider text-[#546E61]">
              {lang === 'ar' ? 'معرّفات المدير المعتمدة (UIDs)' : 'Bootstrapped Admin UIDs'}
            </p>
            <ul className="rounded-2xl border border-[#1A3C2F]/15 bg-white p-3 space-y-1.5 font-en text-[11px]">
              {BOOTSTRAPPED_ADMIN_UIDS.map((uid) => (
                <li key={uid} className="flex items-center justify-between font-bold text-[#1A3C2F]">
                  <span className="truncate max-w-[320px]">{uid}</span>
                  <span className="rounded-md bg-[#DCE8DE] px-2 py-0.5 text-[10px] text-[#1E6B38]">
                    System UID
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {admins.length > 0 && (
            <div className="space-y-2">
              <p className="font-extrabold text-xs uppercase tracking-wider text-[#546E61]">
                {lang === 'ar' ? 'سجلات قاعدة البيانات النشطة (/admins)' : 'Active /admins Registry'}
              </p>
              <ul className="divide-y divide-[#1A3C2F]/10 rounded-2xl border border-[#1A3C2F]/15 bg-white px-3 max-h-40 overflow-y-auto">
                {admins.map((adm) => (
                  <li key={adm.uid} className="py-2.5 text-xs flex items-center justify-between">
                    <div>
                      <p className="font-bold text-[#1A3C2F]">{adm.displayName || adm.email}</p>
                      <p className="font-en text-[10px] text-[#546E61]">{adm.uid}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="pt-2 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="palm-btn-gold min-h-[44px] rounded-xl px-6 text-xs font-extrabold cursor-pointer"
          >
            {lang === 'ar' ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
