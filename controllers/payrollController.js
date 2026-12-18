const payrollService = require('../services/payrollService');
const payrollExportService = require('../services/payrollExportService');
const PayrollExport = require('../models/PayrollExport');
const mongoose = require('mongoose');
const logger = require('../config/logger');
const catchAsync = require('../utils/catchAsync');

class PayrollController {
    /**
     * Get Payroll Summary
     * @route GET /api/payroll/summary
     */
    getSummary = catchAsync(async (req, res) => {
        const { startDate, endDate } = req.query;
        const organizationId = req.user.organizationId;

        if (!startDate || !endDate) {
            return res.status(400).json({
                success: false,
                code: 'VALIDATION_ERROR',
                message: 'StartDate and EndDate are required'
            });
        }

        if (!organizationId) {
            return res.status(400).json({
                success: false,
                code: 'ORGANIZATION_REQUIRED',
                message: 'User does not belong to an organization'
            });
        }

        const summary = await payrollService.getPayrollSummary(organizationId, startDate, endDate);

        logger.business('Payroll Summary Generated', {
            event: 'payroll_summary_generated',
            organizationId,
            startDate,
            endDate,
            totalEmployees: summary.summary?.totalEmployees || 0,
            totalGrossPay: summary.summary?.totalGrossPay || 0,
            userEmail: req.user.email,
            timestamp: new Date().toISOString()
        });

        res.status(200).json({
            success: true,
            code: 'PAYROLL_SUMMARY_SUCCESS',
            data: summary
        });
    });

    /**
     * Professional payroll export (JSON with CSV + summary + rows).
     * @route POST /api/payroll/export-data
     */
    exportData = catchAsync(async (req, res) => {
        const { startDate, endDate, payFrequency, payDate, employeeEmails, format } = req.body;
        const organizationId = req.user.organizationId;

        if (!startDate || !endDate) {
            return res.status(400).json({
                success: false,
                code: 'VALIDATION_ERROR',
                message: 'StartDate and EndDate are required'
            });
        }
        if (!organizationId) {
            return res.status(400).json({
                success: false,
                code: 'ORGANIZATION_REQUIRED',
                message: 'User does not belong to an organization'
            });
        }

        const result = await payrollExportService.buildExport({
            organizationId,
            startDate,
            endDate,
            payFrequency: payFrequency || 'fortnightly',
            payDate,
            employeeEmails: Array.isArray(employeeEmails) ? employeeEmails : null,
            format: format || 'standard'
        });
        const summary = payrollExportService.summarize(result);

        // Persist the generated file so it appears in the Generated Payroll
        // list and can be downloaded/shared again later.
        const record = await PayrollExport.create({
            organizationId: String(organizationId),
            filename: result.filename,
            format: result.metadata.format,
            periodStart: result.metadata.periodStart,
            periodEnd: result.metadata.periodEnd,
            payDate: result.metadata.payDate,
            payFrequency: result.metadata.payFrequency,
            summary,
            totals: result.totals,
            csv: result.csv,
            createdBy: req.user.email
        });

        logger.business('Payroll Export Generated', {
            event: 'payroll_export_generated',
            organizationId,
            exportId: String(record._id),
            startDate,
            endDate,
            payFrequency: result.metadata.payFrequency,
            format: result.metadata.format,
            totalEmployees: summary.employees,
            totalGrossPay: summary.totalGrossPay,
            userEmail: req.user.email,
            timestamp: new Date().toISOString()
        });

        return res.status(200).json({
            success: true,
            code: 'PAYROLL_EXPORT_SUCCESS',
            data: {
                id: String(record._id),
                filename: result.filename,
                format: result.metadata.format,
                summary,
                metadata: result.metadata,
                createdAt: record.createdAt
            }
        });
    });

    /** List generated payroll exports for the organisation (newest first). */
    listExports = catchAsync(async (req, res) => {
        const organizationId = req.user.organizationId;
        if (!organizationId) {
            return res.status(400).json({
                success: false,
                code: 'ORGANIZATION_REQUIRED',
                message: 'User does not belong to an organization'
            });
        }
        const records = await PayrollExport.find({ organizationId: String(organizationId) })
            .sort({ createdAt: -1 })
            .limit(100)
            .select('-csv')
            .lean();
        return res.status(200).json({
            success: true,
            code: 'PAYROLL_EXPORTS_SUCCESS',
            data: records.map((r) => ({
                id: String(r._id),
                filename: r.filename,
                format: r.format || 'standard',
                periodStart: r.periodStart,
                periodEnd: r.periodEnd,
                payDate: r.payDate,
                payFrequency: r.payFrequency,
                summary: r.summary || {},
                createdBy: r.createdBy,
                createdAt: r.createdAt
            }))
        });
    });

    /** Download a generated payroll export (CSV content + filename). */
    downloadExport = catchAsync(async (req, res) => {
        const organizationId = req.user.organizationId;
        const { id } = req.params;
        if (!organizationId) {
            return res.status(400).json({
                success: false,
                code: 'ORGANIZATION_REQUIRED',
                message: 'User does not belong to an organization'
            });
        }
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({
                success: false,
                code: 'INVALID_EXPORT_ID',
                message: 'Invalid payroll export id'
            });
        }
        const record = await PayrollExport.findOne({
            _id: id,
            organizationId: String(organizationId)
        }).lean();
        if (!record) {
            return res.status(404).json({
                success: false,
                code: 'PAYROLL_EXPORT_NOT_FOUND',
                message: 'Payroll export not found'
            });
        }
        return res.status(200).json({
            success: true,
            code: 'PAYROLL_EXPORT_DOWNLOAD_SUCCESS',
            data: {
                id: String(record._id),
                filename: record.filename,
                format: record.format || 'standard',
                csv: record.csv
            }
        });
    });

    /** Delete a generated payroll export. */
    deleteExport = catchAsync(async (req, res) => {
        const organizationId = req.user.organizationId;
        const { id } = req.params;
        if (!organizationId) {
            return res.status(400).json({
                success: false,
                code: 'ORGANIZATION_REQUIRED',
                message: 'User does not belong to an organization'
            });
        }
        if (!mongoose.Types.ObjectId.isValid(id)) {
            return res.status(400).json({
                success: false,
                code: 'INVALID_EXPORT_ID',
                message: 'Invalid payroll export id'
            });
        }
        const result = await PayrollExport.deleteOne({
            _id: id,
            organizationId: String(organizationId)
        });
        if (!result.deletedCount) {
            return res.status(404).json({
                success: false,
                code: 'PAYROLL_EXPORT_NOT_FOUND',
                message: 'Payroll export not found'
            });
        }
        return res.status(200).json({
            success: true,
            code: 'PAYROLL_EXPORT_DELETED',
            message: 'Payroll export deleted'
        });
    });

    /**
     * Export Payroll Data
     * @route POST /api/payroll/export/:format
     */
    exportPayroll = catchAsync(async (req, res) => {
        const { format } = req.params;
        const { startDate, endDate } = req.body;
        const organizationId = req.user.organizationId;

        if (!startDate || !endDate) {
            return res.status(400).json({
                success: false,
                code: 'VALIDATION_ERROR',
                message: 'StartDate and EndDate are required'
            });
        }

        const summary = await payrollService.getPayrollSummary(organizationId, startDate, endDate);

        logger.business('Payroll Export Generated', {
            event: 'payroll_export_generated',
            organizationId,
            format,
            startDate,
            endDate,
            userEmail: req.user.email,
            timestamp: new Date().toISOString()
        });

        if (format === 'json') {
            return res.status(200).json({
                success: true,
                code: 'PAYROLL_EXPORT_SUCCESS',
                data: summary
            });
        } else if (format === 'csv') {
            // Simplified CSV generation
            let csv = 'Employee,Email,Hours,Gross Pay,Tax,Super\n';
            summary.employees.forEach(emp => {
                csv += `"${emp.name}","${emp.email}",${emp.hoursWorked},${emp.grossPay},${emp.tax},${emp.super}\n`;
            });
            
            res.header('Content-Type', 'text/csv');
            res.attachment(`payroll-${startDate}-${endDate}.csv`);
            return res.send(csv);
        } else {
            return res.status(400).json({
                success: false,
                code: 'INVALID_FORMAT',
                message: 'Invalid format. Supported formats: json, csv'
            });
        }
    });
}

module.exports = new PayrollController();
