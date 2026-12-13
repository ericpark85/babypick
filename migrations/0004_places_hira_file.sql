-- 전국 병의원 및 약국 현황 (건강보험심사평가원 공공데이터, 공공누리 출처표시): parking from the file's 주차 field.
ALTER TABLE places ADD COLUMN parking INTEGER NOT NULL DEFAULT 0;
