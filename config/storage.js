const { S3Client } = require('@aws-sdk/client-s3');
const multer = require('multer');
const multerS3 = require('multer-s3');
const path = require('path');
const fs = require('fs');
const { scopePath } = require('../utils/envScope');
const { organizationScopedKey } = require('../utils/fileTenantScope');

// Ensure uploads directory exists for local fallback
const uploadDir = path.join(__dirname, '../uploads');
if (process.env.SERVERLESS !== 'true' && !fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

let isR2Configured = process.env.R2_ACCOUNT_ID &&
                       process.env.R2_ACCESS_KEY_ID &&
                       process.env.R2_SECRET_ACCESS_KEY &&
                       process.env.R2_BUCKET_NAME;

const fileFilter = (req, file, cb) => {
    // Check file type - allow images and PDF files
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/heif', 'image/heic', 'application/pdf'];
    
    console.log(`File upload attempt - Original name: ${file.originalname}, MIME type: ${file.mimetype}, Field name: ${file.fieldname}`);
    
    // Check MIME type first
    if (allowedTypes.includes(file.mimetype)) {
        console.log(`File accepted based on MIME type: ${file.mimetype}`);
        cb(null, true);
        return;
    }
    
    // Fallback: Check file extension for cases where MIME type detection fails
    const fileExtension = path.extname(file.originalname).toLowerCase();
    const allowedExtensions = ['.jpg', '.jpeg', '.png', '.heif', '.heic', '.pdf'];
    
    if (allowedExtensions.includes(fileExtension)) {
        console.log(`File accepted based on extension: ${fileExtension} (MIME type was: ${file.mimetype})`);
        cb(null, true);
    } else {
        console.log(`File rejected - MIME type: ${file.mimetype}, Extension: ${fileExtension}`);
        cb(new Error(`Invalid file type. Only JPEG, PNG, HEIF images and PDF files are allowed. Received: ${file.mimetype} with extension ${fileExtension}`));
    }
};

const limits = {
    fileSize: 10 * 1024 * 1024 // 10MB limit
};

const sanitizeFolder = (folder) =>
    String(folder || '')
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '')
        .replace(/\.\./g, '');

const resolveUploadFolder = (req, file) => {
    const explicitFolder = sanitizeFolder(req.uploadFolder);
    if (explicitFolder) return explicitFolder;

    const requestUploadType = String(
        req?.query?.uploadType ||
        req?.query?.folder ||
        req?.headers?.['x-upload-type'] ||
        req?.body?.uploadType ||
        ''
    ).trim().toLowerCase();

    const uploadTypeToFolder = {
        receipt: 'receipts',
        receipts: 'receipts',
        expense_receipt: 'receipts',
        logo: 'logos',
        logos: 'logos',
        certification: 'certifications',
        certifications: 'certifications',
        photo: 'profileImage',
        profile: 'profileImage'
    };

    if (uploadTypeToFolder[requestUploadType]) {
        return uploadTypeToFolder[requestUploadType];
    }

    // Default folder mapping by field name
    if (file.fieldname === 'logo') return 'logos';
    if (file.fieldname === 'receipt') return 'receipts';
    if (file.fieldname === 'receipts') return 'receipts';
    if (file.fieldname === 'certification') return 'certifications';
    if (file.fieldname === 'photo') return 'profileImage';
    return 'others';
};

let upload;
let s3Client;

if (isR2Configured) {
    console.log('Using Cloudflare R2 for storage');
    console.log('R2 Account ID:', process.env.R2_ACCOUNT_ID);
    console.log('R2 Bucket:', process.env.R2_BUCKET_NAME);
    console.log('R2 Public Domain:', process.env.R2_PUBLIC_DOMAIN);
    
    try {
        s3Client = new S3Client({
            region: 'auto',
            endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID,
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
            },
        });
        console.log('R2 S3Client initialized successfully');
    } catch (error) {
        console.error('Failed to initialize R2 S3Client:', error);
        console.log('Falling back to local disk storage');
        isR2Configured = false;
    }
}

// Separate block for Multer initialization to respect potential fallback above
if (isR2Configured) {
    upload = multer({
        storage: multerS3({
            s3: s3Client,
            bucket: process.env.R2_BUCKET_NAME,
            contentType: multerS3.AUTO_CONTENT_TYPE,
            key: function (req, file, cb) {
                const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
                const folder = resolveUploadFolder(req, file);
                
                // R2 is a single shared bucket for dev and prod. Prefix the
                // object path with the environment so a dev upload can never
                // collide with or overwrite a prod object.
                const scopedKey = scopePath(`${folder}/${file.fieldname}-${uniqueSuffix}${path.extname(file.originalname)}`);

                // Tenant scoping: when the request carries a validated
                // organisation context, embed it in the key so private reads
                // can prove ownership without a database lookup. Logos are
                // excluded because they are publicly served from `logos/`.
                let key = scopedKey;
                const contextOrgId =
                    req.organizationContext && req.organizationContext.organizationId;
                if (contextOrgId && folder !== 'logos') {
                    try {
                        key = organizationScopedKey(scopedKey, contextOrgId);
                    } catch (scopeError) {
                        console.warn(`Could not tenant-scope upload key: ${scopeError.message}`);
                    }
                }

                console.log(`Uploading file to R2: ${key}`);
                cb(null, key);
            }
        }),
        fileFilter: fileFilter,
        limits: limits
    });
} else {
    console.log('R2 credentials not found or initialization failed, falling back to local disk storage');
    // Fallback to disk storage
    const storage = multer.diskStorage({
        destination: "./uploads",
        filename: (req, file, cb) => {
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
            cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
        }
    });
    upload = multer({ 
        storage: storage,
        fileFilter: fileFilter,
        limits: limits
    });
}

module.exports = { upload, isR2Configured, s3Client };
