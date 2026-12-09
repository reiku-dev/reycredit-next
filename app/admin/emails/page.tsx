import { PageHeader } from "@/components/app/primitives";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmailLog } from "@/features/admin/email-log";
import { DeliveryLog } from "@/features/admin/notifications-admin";

export default function EmailsPage() {
  return (
    <>
      <PageHeader title="Email log" description="Every email the system has sent, and every scheduled message and phone notification with what happened to it." />
      <Tabs defaultValue="emails">
        <TabsList>
          <TabsTrigger value="emails">Emails</TabsTrigger>
          <TabsTrigger value="delivery">Delivery log</TabsTrigger>
        </TabsList>
        <TabsContent value="emails"><EmailLog /></TabsContent>
        <TabsContent value="delivery"><DeliveryLog /></TabsContent>
      </Tabs>
    </>
  );
}
