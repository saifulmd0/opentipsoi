import { BrowserRouter, Route, Routes } from "react-router-dom";
import { HelpPage } from "./pages/Help";
import { AuthGate, useAuth } from "./auth";
import { LiveProvider } from "./live";
import { StaffShell } from "./components/Shell";
import { DailyAttendancePage, JobCardPage, MonthlyAttendancePage } from "./pages/Attendance";
import { CorrectionsPage } from "./pages/Corrections";
import { LeaveBalancesPage, LeaveRequestsPage, LeaveTypesPage } from "./pages/Leave";
import { LoansPage, PayrollRunPage, PayrollRunsPage, PayrollSettingsPage, PayslipPage, PayslipsPrintPage, SalariesPage } from "./pages/Payroll";
import { DeviceDetail } from "./pages/DeviceDetail";
import { Devices } from "./pages/Devices";
import { EmployeeEdit } from "./pages/EmployeeEdit";
import { Employees } from "./pages/Employees";
import { EmployeeImport } from "./pages/EmployeeImport";
import { Punches } from "./pages/Punches";
import { HolidaysPage, RosterPage, ShiftsPage } from "./pages/Schedules";
import { Settings } from "./pages/Settings";
import { IntegrationsPage } from "./pages/Integrations";
import { ChangePassword, RequireTwoFactor, Setup, SignIn } from "./pages/SignIn";
import { Today } from "./pages/Today";
import { PortalApp } from "./pages/Portal";
import { AccountPage } from "./components/Account";

export function App() {
  return (
    <AuthGate
      gate={(status, refresh) => {
        if (!status) return <div className="signin" aria-busy="true" />;
        if (status.needsSetup) return <Setup onDone={refresh} />;
        if (!status.user) return <SignIn status={status} onDone={refresh} />;
        if (status.user.mustChangePassword) return <ChangePassword status={status} onDone={refresh} />;
        return <RequireTwoFactor onDone={refresh} />;
      }}
    >
      <ByRole />
    </AuthGate>
  );
}

/** Employees get their portal; staff get the full app. */
function ByRole() {
  const { me } = useAuth();
  if (me.role === "employee") return <PortalApp />;
  return (
    <>
      <LiveProvider>
        <BrowserRouter>
          <StaffShell>
            <Routes>
              <Route path="/" element={<Today />} />
              <Route path="/attendance" element={<DailyAttendancePage />} />
              <Route path="/attendance/month" element={<MonthlyAttendancePage />} />
              <Route path="/attendance/corrections" element={<CorrectionsPage />} />
              <Route path="/attendance/employees/:id" element={<JobCardPage />} />
              <Route path="/leave" element={<LeaveRequestsPage />} />
              <Route path="/leave/balances" element={<LeaveBalancesPage />} />
              <Route path="/leave/types" element={<LeaveTypesPage />} />
              <Route path="/payroll" element={<PayrollRunsPage />} />
              <Route path="/payroll/runs/:id" element={<PayrollRunPage />} />
              <Route path="/payroll/runs/:id/payslips" element={<PayslipsPrintPage />} />
              <Route path="/payroll/payslips/:id" element={<PayslipPage />} />
              <Route path="/payroll/salaries" element={<SalariesPage />} />
              <Route path="/payroll/loans" element={<LoansPage />} />
              <Route path="/payroll/settings" element={<PayrollSettingsPage />} />
              <Route path="/schedules" element={<ShiftsPage />} />
              <Route path="/schedules/roster" element={<RosterPage />} />
              <Route path="/schedules/holidays" element={<HolidaysPage />} />
              <Route path="/employees" element={<Employees />} />
              <Route path="/employees/new" element={<EmployeeEdit />} />
              <Route path="/employees/import" element={<EmployeeImport />} />
              <Route path="/employees/:id" element={<EmployeeEdit />} />
              <Route path="/devices" element={<Devices />} />
              <Route path="/devices/:serial" element={<DeviceDetail />} />
              <Route path="/punches" element={<Punches />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/integrations" element={<IntegrationsPage />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/help" element={<HelpPage />} />
              <Route path="*" element={<p>That page does not exist.</p>} />
            </Routes>
          </StaffShell>
        </BrowserRouter>
      </LiveProvider>
    </>
  );
}
