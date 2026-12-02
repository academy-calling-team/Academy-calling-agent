-- Run before deploying the registration change. Legacy eligibility does not attest to consent.
SET @overseas_source_ddl = (
    SELECT IF(COUNT(*) = 0,
        'ALTER TABLE w6_accounts ADD COLUMN overseas_transfer_consent_source VARCHAR(20) NULL DEFAULT ''legacy_migrated''',
        'SELECT 1')
    FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'w6_accounts'
        AND column_name = 'overseas_transfer_consent_source'
);
PREPARE overseas_source_stmt FROM @overseas_source_ddl;
EXECUTE overseas_source_stmt;
DEALLOCATE PREPARE overseas_source_stmt;

SET @overseas_timestamp_ddl = (
    SELECT IF(COUNT(*) = 0,
        'ALTER TABLE w6_accounts ADD COLUMN overseas_transfer_agreed_at DATETIME NULL',
        'SELECT 1')
    FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'w6_accounts'
        AND column_name = 'overseas_transfer_agreed_at'
);
PREPARE overseas_timestamp_stmt FROM @overseas_timestamp_ddl;
EXECUTE overseas_timestamp_stmt;
DEALLOCATE PREPARE overseas_timestamp_stmt;

ALTER TABLE w6_accounts ALTER COLUMN overseas_transfer_consent_source DROP DEFAULT;
